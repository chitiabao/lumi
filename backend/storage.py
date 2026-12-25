import hashlib
import json
import os
import re
from pathlib import Path
from tempfile import NamedTemporaryFile

from schema.device import DeviceRequest, DeviceResult, DeviceSnapshot


EXAMPLES = Path(__file__).resolve().parents[1] / 'examples' / 'photonic'


def data_dir():
    local = Path(os.environ.get('LOCALAPPDATA', Path.home() / '.local' / 'share'))
    return Path(os.environ.get('LUMI_DATA_DIR', local / 'Lumi' / 'router'))


def _write(path, writer):
    path.parent.mkdir(parents=True, exist_ok=True)
    with NamedTemporaryFile(dir=path.parent, delete=False) as stream:
        temp = Path(stream.name)
        try:
            writer(stream)
            stream.flush()
            os.fsync(stream.fileno())
        except BaseException:
            stream.close()
            temp.unlink(missing_ok=True)
            raise
    try:
        temp.replace(path)
    finally:
        temp.unlink(missing_ok=True)


def _json(path, value):
    data = json.dumps(value, ensure_ascii=False, allow_nan=False, separators=(',', ':')).encode()
    _write(path, lambda f: f.write(data))


def _replay_fields(result):
    metadata = result['metadata']
    return dict(config=json.dumps(result['config'], sort_keys=True, allow_nan=False),
                parameters=json.dumps(metadata['parameters'], sort_keys=True, allow_nan=False),
                engineVersion=metadata['engineVersion'], seed=metadata['seed'],
                configVersion=result['configVersion'], structureVersion=result['structure']['version'])


def _snapshot(snapshot, request):
    snap = DeviceSnapshot.model_validate(snapshot)
    if request is not None:
        body = DeviceRequest.model_validate(request)
        if (not body.requestId.strip() or body.configVersion != snap.configVersion
                or body.config.iterations != snap.total):
            raise ValueError('任务请求与快照不匹配')
    elif snap.status != 'complete':
        raise ValueError('未完成任务缺少请求')
    if snap.iteration > snap.total or (snap.status == 'complete' and snap.iteration != snap.total):
        raise ValueError('任务进度与状态不匹配')
    return snap.model_dump(exclude_none=True)


def _checksum(folder):
    digest = hashlib.sha256()
    for name in ('result.json', 'arrays.npz'):
        with (folder / name).open('rb') as stream:
            while chunk := stream.read(1024 * 1024):
                digest.update(chunk)
    return digest.hexdigest()


class Store:
    def __init__(self, root):
        self.root = Path(root)

    def directory(self, task_id):
        if not re.fullmatch(r'[a-zA-Z0-9_-]+', task_id):
            raise ValueError('非法任务编号')
        return self.root / task_id

    def save_state(self, snapshot, request=None):
        _json(self.directory(snapshot['taskId']) / 'state.json', {
            'snapshot': _snapshot(snapshot, request),
            'request': request,
        })

    def records(self):
        for path in self.root.glob('*/state.json'):
            try:
                state = json.loads(path.read_bytes())
                snap = _snapshot(state['snapshot'], state['request'])
                if path.parent == self.directory(snap['taskId']):
                    yield snap, state['request']
            except (OSError, ValueError, KeyError, TypeError):
                continue

    def write_artifacts(self, result, arrays):
        import numpy as np

        from engine.device import verify_arrays

        result = DeviceResult.model_validate(result).model_dump(exclude_none=True)
        folder = self.directory(result['taskId'])
        if 'density' not in arrays or any(np.asarray(a).dtype.hasobject for a in arrays.values()):
            raise ValueError('缺少密度矩阵或数组格式无效')
        arrays = {**arrays, **_replay_fields(result)}
        verify_arrays(result, arrays)
        _write(folder / 'arrays.npz', lambda f: np.savez_compressed(f, **arrays))
        _json(folder / 'result.json', result)
        _json(folder / 'checksum.json', _checksum(folder))

    def save_result(self, result, arrays):
        """Publish a standalone, precomputed example."""
        folder = self.directory(result['taskId'])
        (folder / 'state.json').unlink(missing_ok=True)
        self.write_artifacts(result, arrays)
        total = result['config']['iterations']
        snap = dict(kind='snapshot', taskId=result['taskId'],
                    structureVersion=result['structure']['version'],
                    configVersion=result['configVersion'], status='complete',
                    sequence=len(result['curve']) + 1, iteration=total, total=total,
                    curve=result['curve'], logs=result['logs'], structure=result['structure'], format=result['format'])
        self.save_state(snap)

    def _load_result(self, task_id):
        folder = self.directory(task_id)
        record = json.loads((folder / 'state.json').read_bytes())
        if not isinstance(record, dict) or not isinstance(record.get('snapshot'), dict):
            raise ValueError('任务状态无效')
        request = record.get('request')
        state = _snapshot(record['snapshot'], request)
        if state['taskId'] != task_id or state['status'] != 'complete':
            raise ValueError('任务编号无效或任务尚未完成')
        result = DeviceResult.model_validate_json((folder / 'result.json').read_bytes())
        if (result.taskId != task_id or result.structure.version != state['structureVersion']
                or result.configVersion != state['configVersion']
                or result.structure.model_dump(exclude_none=True) != state.get('structure')):
            raise ValueError('结果与结构版本不匹配')
        data = result.model_dump(exclude_none=True)
        if (state['total'] != result.config.iterations or data['curve'] != state['curve']
                or data['logs'] != state['logs'] or (request is None) != (result.source == 'precomputed')
                or request is not None and request['config'] != data['config']):
            raise ValueError('结果与任务请求或快照不匹配')
        return result

    def result(self, task_id):
        return self.replay(task_id)[0]

    def replay(self, task_id):
        result = self._load_result(task_id)
        return result, self.density(task_id, result)

    def density(self, task_id, result=None):
        import numpy as np
        from engine.device import verify_arrays

        if result is None:
            result = self._load_result(task_id)
        if result.taskId != task_id:
            raise ValueError('复算任务编号不匹配')
        folder = self.directory(task_id)
        data = result.model_dump(exclude_none=True)
        if _checksum(folder) != json.loads((folder / 'checksum.json').read_bytes()):
            raise ValueError('结果或场数组校验失败')
        with np.load(folder / 'arrays.npz', allow_pickle=False) as arrays:
            for name, value in _replay_fields(data).items():
                if name not in arrays or not np.array_equal(arrays[name], value):
                    raise ValueError('复算参数与结果不匹配')
            verify_arrays(data, arrays)
            return arrays['density']
