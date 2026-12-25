import pytest
from pydantic import ValidationError

from engine.examples import bend, converter, forward, router, splitter, xor
from schema.device import DeviceConfig, DeviceRequest


@pytest.mark.parametrize('config', [router(), bend(), bend('joint'), converter(), xor(),
                                    splitter(), splitter((0.2, 0.3, 0.5))])
def test_request_roundtrip(config):
    for c in (config, forward(config)):
        req = DeviceRequest(requestId='demo', configVersion=3, config=c)
        assert DeviceRequest.model_validate_json(req.model_dump_json()).config.model_dump(exclude_none=True) == c


def test_case_ids_and_refs():
    c = xor()
    assert len({k['wavelength'] for k in c['cases']}) == 1
    c['cases'][0]['id'] = '11'
    with pytest.raises(ValidationError, match='cases'):
        DeviceConfig.model_validate(c)
    c = splitter()
    c['ports'][0]['id'] = 'source'
    with pytest.raises(ValidationError, match='inputs'):
        DeviceConfig.model_validate(c)
    c['cases'][0]['inputs'][0]['port'] = 'source'
    DeviceConfig.model_validate(c)


@pytest.mark.parametrize('change', [dict(weight=0), dict(weight=float('nan')), dict(case='absent'),
                                    dict(ratios=[0.6, 0.7]), dict(ratios=[1.0]), dict(threshold=0.2),
                                    dict(kind='python'), dict(outputs=[dict(port='IN', mode='TE0')]*2)])
def test_invalid_objective(change):
    c = splitter()
    c['objectives'][0].update(change)
    with pytest.raises(ValidationError, match='objectives'):
        DeviceConfig.model_validate(c)
