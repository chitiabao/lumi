from fastapi.testclient import TestClient

from engine.device import validate_config
from backend.main import create_app
from engine.chip_extraction import coupler_config
from schema.template import TemplateDetail
from test_backend import client


def test_template_catalog(tmp_path):
    with client(tmp_path) as c:
        catalog = c.get('/api/templates').json()
        assert len(catalog) == 15
        assert {m['id'] for m in catalog} == {
            'benes', 'mzi', 'blank', 'mzi-circuit', 'new', 'geometry', 'joint', 'equal', 'custom',
            'splitter-1x4', 'router', 'converter', 'xor', 'blank-device', 'coupler'}
        for meta in catalog:
            key = meta['id']
            assert 'example' not in meta and 'config' not in meta
            detail = c.get('/api/templates/' + key).json()
            assert TemplateDetail.model_validate(detail).model_dump(exclude_none=True) == detail
            assert meta == detail['meta']
            config = detail['config']
            assert meta['name'] == config['name']
            targets = {step['target'] for step in meta['nextSteps']}
            assert {'run', 'results'} <= targets
            if meta['kind'] == 'device':
                validate_config(config)
                assert targets <= {'setup', 'ports', 'guides', 'cases', 'goals', 'run', 'results'}
                assert meta['defaults'] == {k: v for k, v in config.items() if isinstance(v, (str, float, int))}
                for field in ('ports', 'cases', 'objectives'):
                    assert meta[field] == config[field]
                assert meta['preview']['ports'] == [{k: p[k] for k in ('id', 'side', 'centerNm')}
                                                    for p in config['ports']]
                if key == 'coupler':
                    assert config == coupler_config()
                if key == 'splitter-1x4':
                    assert config['objectives'][0]['ratios'] == [0.25] * 4
                if key in ('new', 'blank-device'):
                    assert bool(config['guides']) == (key == 'new')
            else:
                assert meta['kind'] == ('circuit' if key == 'mzi-circuit' else 'chip')
                assert targets == {'project', 'simulation', 'run', 'results'}
                design = config['design']
                root = next(v for v in design['circuits'] if v['id'] == design['root'])
                assert meta['ports'] == root['ports']
                assert meta['cases'] == [config['test']]
                assert meta['objectives'] == [config['rules']]
                values = config | config['test'] | config['rules']
                assert all(values[k] == v for k, v in meta['defaults'].items())
                if key != 'mzi-circuit':
                    assert config == c.get('/api/chips/templates/' + key).json()
        assert c.get('/api/templates/unknown').status_code == 404


def test_registered_examples_match_template_configs(tmp_path):
    with TestClient(create_app(tmp_path), base_url='http://localhost') as c:
        catalog = c.get('/api/templates').json()
        linked = {m['id']: m['example'] for m in catalog if 'example' in m}
        assert set(linked) == {'geometry', 'joint', 'equal', 'custom', 'router', 'converter', 'xor'}
        for key, task in linked.items():
            detail = c.get('/api/templates/' + key).json()
            assert detail['meta']['example'] == task
            result = c.get(f'/api/tasks/{task}/result').json()
            assert result['source'] == 'precomputed'
            assert result['config'] == detail['config']
