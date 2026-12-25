from __future__ import annotations

import json
import sqlite3
from contextlib import closing, contextmanager
from pathlib import Path
from uuid import uuid4

from schema.device import DeviceConfig, DeviceProject


class Conflict(Exception):
    def __init__(self, current: int):
        self.current = current
        super().__init__(f'工程已更新至修订 {current}')


def _json(model):
    return json.dumps(model.model_dump(exclude_none=True), ensure_ascii=False, allow_nan=False, separators=(',', ':'))


def check_reference(task_id, structure_version):
    if (task_id is None) != (structure_version is None):
        raise ValueError('任务编号与结构版本须同时提供')


class DeviceStore:
    def __init__(self, root):
        self.path = Path(root) / '.devices' / 'projects.sqlite3'
        self.path.parent.mkdir(parents=True, exist_ok=True)
        with self._connection(write=True) as db:
            db.execute('''CREATE TABLE IF NOT EXISTS projects (
                projectId TEXT NOT NULL, revision INTEGER NOT NULL, designVersion INTEGER NOT NULL,
                config TEXT NOT NULL, taskId TEXT, structureVersion TEXT, changes TEXT NOT NULL,
                restoredFrom INTEGER, PRIMARY KEY (projectId, revision))''')

    @contextmanager
    def _connection(self, write=False):
        with closing(sqlite3.connect(self.path)) as db, db:
            db.row_factory = sqlite3.Row
            if write:
                db.execute('BEGIN IMMEDIATE')
            yield db

    @staticmethod
    def _row(db, project_id, revision=None):
        if revision is None:
            row = db.execute('SELECT * FROM projects WHERE projectId=? ORDER BY revision DESC LIMIT 1', (project_id,)).fetchone()
        else:
            row = db.execute('SELECT * FROM projects WHERE projectId=? AND revision=?', (project_id, revision)).fetchone()
        if row is None:
            raise KeyError((project_id, revision))
        return row

    @staticmethod
    def _model(row):
        check_reference(row['taskId'], row['structureVersion'])
        return DeviceProject(projectId=row['projectId'], revision=row['revision'], designVersion=row['designVersion'],
                             config=DeviceConfig.model_validate_json(row['config']), taskId=row['taskId'],
                             structureVersion=row['structureVersion'])

    def _insert(self, db, project_id, revision, version, config, task_id, structure_version, changes, restored_from=None):
        check_reference(task_id, structure_version)
        db.execute('''INSERT INTO projects
            (projectId, revision, designVersion, config, taskId, structureVersion, changes, restoredFrom)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)''',
                   (project_id, revision, version, _json(config), task_id, structure_version,
                    json.dumps(changes, ensure_ascii=False), restored_from))
        return DeviceProject(projectId=project_id, revision=revision, designVersion=version,
                             config=config, taskId=task_id, structureVersion=structure_version)

    def create(self, config, task_id=None, structure_version=None):
        with self._connection(write=True) as db:
            return self._insert(db, uuid4().hex, 1, 1, config, task_id, structure_version, ['create'])

    def get(self, project_id, revision=None):
        with self._connection() as db:
            return self._model(self._row(db, project_id, revision))

    def _append(self, project_id, revision, config=None, task_id=None, structure_version=None, from_revision=None):
        with self._connection(write=True) as db:
            current = self._row(db, project_id)
            if revision != current['revision']:
                raise Conflict(current['revision'])
            if from_revision is not None:
                source = self._row(db, project_id, from_revision)
                config = DeviceConfig.model_validate_json(source['config'])
                task_id, structure_version = source['taskId'], source['structureVersion']
            old = DeviceConfig.model_validate_json(current['config'])
            changes = [] if old == config else ['config']
            if task_id != current['taskId']:
                changes.append('task')
            if structure_version != current['structureVersion']:
                changes.append('structure')
            if from_revision is not None:
                changes.append('restore')
            version = current['designVersion'] + int(old != config)
            return self._insert(db, project_id, revision + 1, version, config, task_id, structure_version,
                                changes, from_revision)

    def save(self, project_id, revision, config, task_id=None, structure_version=None):
        return self._append(project_id, revision, config, task_id, structure_version)

    def restore(self, project_id, revision, from_revision):
        return self._append(project_id, revision, from_revision=from_revision)

    def save_as(self, project_id, revision, name):
        project = self.get(project_id, revision)
        if project.config.name == name:
            return self.create(project.config, project.taskId, project.structureVersion)
        return self.create(DeviceConfig.model_validate(dict(project.config.model_dump(), name=name)))

    def list(self):
        with self._connection() as db:
            rows = db.execute('''SELECT p.projectId, p.revision, p.designVersion, p.config, p.taskId, p.structureVersion
                FROM projects p JOIN (SELECT projectId, max(revision) revision FROM projects GROUP BY projectId) h
                ON p.projectId=h.projectId AND p.revision=h.revision ORDER BY p.rowid DESC''')
            return [self._model(row).model_dump(exclude_none=True) for row in rows]

    def history(self, project_id):
        with self._connection() as db:
            rows = db.execute('''SELECT revision, revision - 1 AS parent, designVersion, changes, restoredFrom
                FROM projects WHERE projectId=? ORDER BY revision DESC''', (project_id,))
            history = [dict(row, changes=json.loads(row['changes'])) for row in rows]
            if not history:
                raise KeyError(project_id)
            return history

    def import_project(self, project):
        with self._connection(write=True) as db:
            return self._insert(db, uuid4().hex, 1, 1, project.config, project.taskId,
                                project.structureVersion, ['import'])
