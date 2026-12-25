from __future__ import annotations

import sqlite3
from contextlib import closing, contextmanager
from pathlib import Path

from fastapi import HTTPException

from backend.chip_store import ChipStore
from engine.chip_evidence import _digest
from engine.chip_extraction import check_calibration
from schema.chip import ChipExtraction, ChipLibraryEntry


class ChipModelStore:
    def __init__(self, root):
        self.path = Path(root) / '.chips' / 'models.sqlite3'
        self.path.parent.mkdir(parents=True, exist_ok=True)
        with self._write() as db:
            db.execute('''CREATE TABLE IF NOT EXISTS models (
                id TEXT NOT NULL, version TEXT NOT NULL, data TEXT NOT NULL,
                PRIMARY KEY (id, version))''')
            db.execute('''CREATE TABLE IF NOT EXISTS extractions (
                taskId TEXT PRIMARY KEY, requestId TEXT NOT NULL UNIQUE,
                deviceProjectId TEXT NOT NULL, revision INTEGER NOT NULL,
                status TEXT NOT NULL, data TEXT NOT NULL)''')
            db.execute('''CREATE INDEX IF NOT EXISTS extraction_device
                          ON extractions(deviceProjectId, revision)''')

    @contextmanager
    def _write(self):
        with closing(sqlite3.connect(self.path)) as db, db:
            db.execute('BEGIN IMMEDIATE')
            yield db

    @staticmethod
    def _put(db, entry):
        check_calibration(entry.model)
        entry = entry.model_copy(update={'references': []})
        row = db.execute('SELECT data FROM models WHERE id=? AND version=?',
                         (entry.id, entry.version)).fetchone()
        if row is None:
            db.execute('INSERT INTO models VALUES (?, ?, ?)', (entry.id, entry.version, entry.model_dump_json()))
        elif ChipLibraryEntry.model_validate_json(row[0]) != entry:
            raise ValueError('模型 id 与版本已存在且内容不同，拒绝篡改')

    def with_references(self, entries):
        if not entries:
            return entries
        chips = ChipStore(self.path.parent.parent)
        names = {}
        for project in chips.list():
            design = chips.get(project['projectId'], project['revision']).config.design
            used = {i.ref for circuit in design.circuits for i in circuit.instances}
            used.update(design.overrides.values())
            for model in design.models:
                digest = model.calibration.get('digest')
                if model.kind == 'extracted' and model.id in used and isinstance(digest, str):
                    key = (model.id, digest)
                    names.setdefault(key, set()).add(project['name'])
        for entry in entries:
            key = (entry.model.id, entry.model.calibration['digest'])
            entry.references = sorted(names.get(key, ()))
        return entries

    def get(self, model_id, version) -> ChipLibraryEntry:
        with closing(sqlite3.connect(self.path)) as db:
            row = db.execute('SELECT data FROM models WHERE id=? AND version=?', (model_id, version)).fetchone()
        if not row:
            raise ValueError('未找到指定库模型与版本')
        return ChipLibraryEntry.model_validate_json(row[0])

    def list(self) -> list[ChipLibraryEntry]:
        with closing(sqlite3.connect(self.path)) as db:
            rows = db.execute('SELECT data FROM models ORDER BY rowid')
            entries = [ChipLibraryEntry.model_validate_json(row[0]) for row in rows]
        return self.with_references(entries)

    def put(self, entry: ChipLibraryEntry) -> ChipLibraryEntry:
        with self._write() as db:
            self._put(db, entry)
        return self.with_references([entry])[0]

    def start(self, job: ChipExtraction) -> tuple[ChipExtraction, bool]:
        with self._write() as db:
            row = db.execute('SELECT data FROM extractions WHERE requestId=?', (job.requestId,)).fetchone()
            if row:
                current = ChipExtraction.model_validate_json(row[0])
                if current.request != job.request or current.digest != job.digest:
                    raise HTTPException(409, '请求编号已用于其他提取条件')
                return current, False
            if job.status == 'published':
                raise HTTPException(409, '提取任务必须确认预览后才能发布')
            try:
                db.execute('''INSERT INTO extractions (taskId, requestId, deviceProjectId, revision, status, data)
                              VALUES (?, ?, ?, ?, ?, ?)''',
                           (job.taskId, job.requestId, job.request.deviceProjectId, job.request.revision,
                            job.status, job.model_dump_json()))
            except sqlite3.IntegrityError as exc:
                raise HTTPException(409, '提取任务编号已存在') from exc
            return job, True

    @staticmethod
    def _extraction(db, tid):
        row = db.execute('SELECT data FROM extractions WHERE taskId=?', (tid,)).fetchone()
        if not row:
            raise KeyError(tid)
        return ChipExtraction.model_validate_json(row[0])

    def extraction(self, tid) -> ChipExtraction:
        with closing(sqlite3.connect(self.path)) as db:
            return self._extraction(db, tid)

    def extractions(self, device_id, revision) -> list[ChipExtraction]:
        with closing(sqlite3.connect(self.path)) as db:
            rows = db.execute('''SELECT data FROM extractions WHERE deviceProjectId=? AND revision=?
                                 ORDER BY rowid DESC''', (device_id, revision))
            return [ChipExtraction.model_validate_json(row[0]) for row in rows]

    @staticmethod
    def _save(db, job):
        db.execute('UPDATE extractions SET status=?, data=? WHERE taskId=?',
                   (job.status, job.model_dump_json(), job.taskId))
        return job

    def update(self, job: ChipExtraction) -> ChipExtraction:
        with self._write() as db:
            current = self._extraction(db, job.taskId)
            if current.status not in ('queued', 'running'):
                return current
            if (current.requestId != job.requestId or current.request != job.request
                    or current.digest != job.digest or job.status == 'published'):
                raise HTTPException(409, '提取任务请求或状态不匹配')
            if current.status == 'running' and (job.status == 'queued' or (
                    job.status == 'running' and job.done < current.done)):
                return current
            return self._save(db, job)

    def cancel(self, tid) -> ChipExtraction:
        with self._write() as db:
            job = self._extraction(db, tid)
            if job.status in ('queued', 'running'):
                job.status = 'cancelled'
                job.reason = '用户已取消提取'
                self._save(db, job)
            return job

    def interrupt_extractions(self):
        with self._write() as db:
            rows = db.execute("SELECT data FROM extractions WHERE status IN ('queued', 'running')").fetchall()
            for row in rows:
                job = ChipExtraction.model_validate_json(row[0])
                job.status = 'interrupted'
                job.reason = '服务重启，提取中断，请重试'
                self._save(db, job)

    def publish(self, tid, digest) -> ChipLibraryEntry:
        with self._write() as db:
            job = self._extraction(db, tid)
            if job.status not in ('complete', 'published') or job.entry is None:
                raise HTTPException(409, '提取任务没有可发布的预览')
            if not digest or job.previewDigest != digest or _digest(job.entry.model_dump()) != digest:
                raise HTTPException(409, '提取预览已变更，请重新确认')
            try:
                self._put(db, job.entry)
            except ValueError as exc:
                raise HTTPException(409, str(exc)) from exc
            if job.status != 'published':
                job.status = 'published'
                self._save(db, job)
        return self.with_references([job.entry])[0]
