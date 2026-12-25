from __future__ import annotations

import json
import sqlite3
from contextlib import closing, contextmanager
from pathlib import Path
from uuid import uuid4

from schema.chip import ChipConfig, ChipRun, ChipSnapshot


class Conflict(Exception):
    def __init__(self, current: int):
        self.current = current
        super().__init__(f'工程已更新至修订 {current}')


def _hardware(config):
    design = config.design.model_dump()
    for circuit in design['circuits']:
        for instance in circuit['instances']:
            del instance['name']
        circuit['instances'].sort(key=lambda item: item['id'])
        circuit['links'].sort(key=lambda item: item['id'])
    # 端口顺序和开关顺序分别决定矩阵轴和控制位，不能排序。
    for field in ('circuits', 'models'):
        design[field].sort(key=lambda item: item['id'])
    return design


def _changes(old, new):
    changes = []
    if old.design != new.design:
        changes.append('design' if _hardware(old) != _hardware(new) else 'view')
    for field in ('control', 'test', 'rules', 'view', 'name', 'requirement', 'assumptions', 'evidence'):
        if field not in changes and getattr(old, field) != getattr(new, field):
            changes.append(field)
    return changes


def _json(model):
    return json.dumps(model.model_dump(), ensure_ascii=False, allow_nan=False, separators=(',', ':'))


class ChipStore:
    def __init__(self, root):
        self.path = Path(root) / '.chips' / 'projects.sqlite3'
        self.path.parent.mkdir(parents=True, exist_ok=True)
        with self._connection(write=True) as db:
            db.execute('''CREATE TABLE IF NOT EXISTS snapshots (
                projectId TEXT NOT NULL, revision INTEGER NOT NULL, designVersion INTEGER NOT NULL,
                name TEXT NOT NULL, config TEXT NOT NULL, changes TEXT NOT NULL, restoredFrom INTEGER,
                PRIMARY KEY (projectId, revision))''')
            db.execute('''CREATE TABLE IF NOT EXISTS runs (
                taskId TEXT PRIMARY KEY, projectId TEXT NOT NULL, revision INTEGER NOT NULL,
                data TEXT NOT NULL, FOREIGN KEY (projectId, revision) REFERENCES snapshots)''')
            db.execute('CREATE INDEX IF NOT EXISTS by_snapshot ON runs(projectId, revision)')
            # 来源运行可以是普通运行，也可以是已完成的实验尝试。
            db.execute('''CREATE TABLE IF NOT EXISTS baselines (
                baselineId TEXT PRIMARY KEY NOT NULL, projectId TEXT NOT NULL, sourceRevision INTEGER NOT NULL,
                sourceRunId TEXT NOT NULL, data TEXT NOT NULL, UNIQUE (projectId, sourceRunId),
                UNIQUE (projectId, baselineId), FOREIGN KEY (projectId, sourceRevision) REFERENCES snapshots)''')
            db.execute('''CREATE TABLE IF NOT EXISTS model_changes (
                changeId TEXT PRIMARY KEY NOT NULL, projectId TEXT NOT NULL, baselineId TEXT,
                requestId TEXT NOT NULL UNIQUE, requestDigest TEXT NOT NULL, revision INTEGER NOT NULL,
                data TEXT NOT NULL, UNIQUE (projectId, changeId, revision),
                FOREIGN KEY (projectId, revision) REFERENCES snapshots,
                FOREIGN KEY (projectId, baselineId) REFERENCES baselines(projectId, baselineId))''')
            db.execute('CREATE INDEX IF NOT EXISTS by_baseline ON model_changes(projectId, baselineId)')
            db.execute('''CREATE TABLE IF NOT EXISTS attempts (
                attemptId TEXT PRIMARY KEY NOT NULL, projectId TEXT NOT NULL, changeId TEXT NOT NULL,
                revision INTEGER NOT NULL, requestId TEXT NOT NULL UNIQUE, requestDigest TEXT NOT NULL,
                taskId TEXT NOT NULL UNIQUE, status TEXT NOT NULL, mode TEXT NOT NULL,
                reason TEXT NOT NULL DEFAULT '', execution TEXT, run TEXT, report TEXT,
                FOREIGN KEY (projectId, changeId, revision) REFERENCES model_changes(projectId, changeId, revision))''')
            db.execute('CREATE INDEX IF NOT EXISTS by_change ON attempts(projectId, changeId, revision)')

    @contextmanager
    def _connection(self, write=False):
        with closing(sqlite3.connect(self.path)) as db, db:
            db.row_factory = sqlite3.Row
            db.execute('PRAGMA foreign_keys = ON')
            # 在读取当前修订号前取得写锁，跨进程的旧提交也会看到最新修订。
            if write:
                db.execute('BEGIN IMMEDIATE')
            yield db

    @staticmethod
    def _row(db, project_id, revision=None):
        if revision is None:
            row = db.execute('SELECT * FROM snapshots WHERE projectId=? ORDER BY revision DESC LIMIT 1',
                             (project_id,)).fetchone()
        else:
            row = db.execute('SELECT * FROM snapshots WHERE projectId=? AND revision=?',
                             (project_id, revision)).fetchone()
        if row is None:
            raise KeyError((project_id, revision))
        return row

    @staticmethod
    def _insert(db, project_id, revision, version, config, changes, restored_from=None):
        data = _json(config)
        snapshot = ChipSnapshot(projectId=project_id, revision=revision, designVersion=version,
                                parent=revision - 1, config=ChipConfig.model_validate_json(data))
        db.execute('''INSERT INTO snapshots (projectId, revision, designVersion, name, config, changes, restoredFrom)
                      VALUES (?, ?, ?, ?, ?, ?, ?)''',
                   (project_id, revision, version, config.name, data, json.dumps(changes), restored_from))
        return snapshot

    def create(self, config: ChipConfig) -> ChipSnapshot:
        with self._connection(write=True) as db:
            return self._insert(db, uuid4().hex, 1, 1, config, ['create'])

    def get(self, project_id, revision=None) -> ChipSnapshot:
        with self._connection() as db:
            row = self._row(db, project_id, revision)
            return ChipSnapshot(projectId=project_id, revision=row['revision'], parent=row['revision'] - 1,
                                designVersion=row['designVersion'], config=ChipConfig.model_validate_json(row['config']))

    def _append(self, project_id, revision, config=None, from_revision=None):
        with self._connection(write=True) as db:
            current = self._row(db, project_id)
            if revision != current['revision']:
                raise Conflict(current['revision'])
            if from_revision is not None:
                config = ChipConfig.model_validate_json(self._row(db, project_id, from_revision)['config'])
            changes = _changes(ChipConfig.model_validate_json(current['config']), config)
            if from_revision is not None:
                changes.append('restore')
            version = current['designVersion'] + int('design' in changes)
            return self._insert(db, project_id, revision + 1, version, config, changes, from_revision)

    def save(self, project_id, revision, config: ChipConfig) -> ChipSnapshot:
        return self._append(project_id, revision, config)

    def restore(self, project_id, revision, from_revision) -> ChipSnapshot:
        return self._append(project_id, revision, from_revision=from_revision)

    def save_as(self, project_id, revision, name) -> ChipSnapshot:
        config = self.get(project_id, revision).config
        return self.create(config.model_copy(update={'name': name}))

    def list(self) -> list[dict]:
        with self._connection() as db:
            return [dict(row) for row in db.execute('''
                SELECT projectId, name, revision, designVersion FROM snapshots
                WHERE rowid IN (SELECT max(rowid) FROM snapshots GROUP BY projectId)
                ORDER BY rowid DESC''')]

    def history(self, project_id) -> list[dict]:
        with self._connection() as db:
            rows = db.execute('''SELECT revision, revision - 1 AS parent, designVersion, changes, restoredFrom
                                 FROM snapshots WHERE projectId=? ORDER BY revision DESC''', (project_id,))
            history = [dict(row, changes=json.loads(row['changes'])) for row in rows]
            if not history:
                raise KeyError(project_id)
            return history

    @staticmethod
    def _insert_run(db, run):
        db.execute('INSERT INTO runs (taskId, projectId, revision, data) VALUES (?, ?, ?, ?)',
                   (run.taskId, run.projectId, run.revision, _json(run)))

    def put_run(self, run: ChipRun):
        with self._connection(write=True) as db:
            row = self._row(db, run.projectId, run.revision)
            if row['designVersion'] != run.designVersion:
                raise ValueError('运行记录与快照的设计版本不匹配')
            self._insert_run(db, run)

    def run(self, project_id, revision, task_id) -> ChipRun:
        key = (project_id, revision, task_id)
        with self._connection() as db:
            rows = db.execute('''SELECT data FROM runs WHERE projectId=? AND revision=? AND taskId=?
                                 UNION ALL
                                 SELECT run FROM attempts WHERE projectId=? AND revision=? AND taskId=?
                                 AND status='complete' AND run IS NOT NULL''', key + key).fetchall()
            if not rows:
                raise KeyError(key)
            if len(rows) != 1:
                raise ValueError('运行记录的任务号重复')
            run = ChipRun.model_validate_json(rows[0]['data'])
            if (run.projectId, run.revision, run.taskId) != key:
                raise ValueError('运行记录与工程、修订或任务号不匹配')
            if run.designVersion != self._row(db, project_id, revision)['designVersion']:
                raise ValueError('运行记录与快照的设计版本不匹配')
            return run

    def interrupt_attempts(self):
        with self._connection(write=True) as db:
            db.execute('''UPDATE attempts SET status='interrupted', reason='服务重启，运行中断，请重试'
                          WHERE status IN ('queued', 'running', 'cancelling')''')

    def runs(self, project_id, revision=None) -> list[ChipRun]:
        with self._connection() as db:
            self._row(db, project_id, revision)
            rows = db.execute('''SELECT data FROM runs WHERE projectId=? AND (? IS NULL OR revision=?)
                                 ORDER BY rowid DESC''', (project_id, revision, revision))
            return [ChipRun.model_validate_json(row['data']) for row in rows]

    def import_project(self, config: ChipConfig, runs: list[ChipRun]) -> ChipSnapshot:
        with self._connection(write=True) as db:
            snapshot = self._insert(db, uuid4().hex, 1, 1, config, ['import'])
            for run in reversed(runs):
                self._insert_run(db, run.model_copy(update={
                    'projectId': snapshot.projectId, 'revision': snapshot.revision,
                    'designVersion': snapshot.designVersion, 'taskId': uuid4().hex,
                    'source': 'archive',
                }))
            return snapshot
