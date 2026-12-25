import json
from pathlib import Path

import pytest
from pydantic import ValidationError
from engine.examples import router
from schema.chip import ChipSnapshot, ChipMetric, ChipMatrix, ChipConfig


def test_chip_wire():
    root = Path(__file__).parents[1] / 'schema/fixtures'
    samples = json.loads((root / 'chip.json').read_bytes())
    for key, cls in [('snapshot', ChipSnapshot), ('metric', ChipMetric), ('matrix', ChipMatrix)]:
        assert cls.model_validate(samples[key]).model_dump() == samples[key]
    with pytest.raises(ValidationError):
        ChipConfig.model_validate(router())
    for patch in samples['invalid']:
        config = samples['snapshot']['config']
        with pytest.raises(ValidationError) as error:
            ChipConfig.model_validate(dict(config, test=config['test'] | patch))
        assert error.value.errors()[0]['loc'][0] == 'test'
    with pytest.raises(ValidationError):
        ChipMetric.model_validate(dict(samples['metric'], xtDb=0))
    with pytest.raises(ValidationError):
        ChipMatrix.model_validate(dict(samples['matrix'], powers=[[1]]))
