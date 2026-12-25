import pytest
from pydantic import ValidationError

from schema.models import FieldMatrix, Mask


FIELD = dict(columns=2, rows=1, origin='lower-left', normalization='peak', component='Ey',
             xMinUm=0, yMinUm=0, widthUm=2, heightUm=1, real=[-1, 1], intensity=[1, 1])


@pytest.mark.parametrize('changes', [dict(real=[0]), dict(intensity=[1]), dict(real=[-2, 1]),
                                     dict(intensity=[-0.1, 1]), dict(rows=0), dict(widthUm=0)])
def test_invalid_field(changes):
    with pytest.raises(ValidationError):
        FieldMatrix.model_validate(FIELD | changes)


@pytest.mark.parametrize('values', [[0], [0, 1, 1], [-1, 0], [0, 1.1]])
def test_invalid_mask(values):
    with pytest.raises(ValidationError):
        Mask(columns=2, rows=1, values=values)


@pytest.mark.parametrize('value', [float('nan'), float('inf'), -float('inf')])
def test_nonfinite_values(value):
    for key in ('real', 'intensity'):
        with pytest.raises(ValidationError):
            FieldMatrix.model_validate(FIELD | {key: [value, 1]})
    with pytest.raises(ValidationError):
        Mask(columns=2, rows=1, values=[value, 1])
    with pytest.raises(ValidationError):
        FieldMatrix.model_validate(FIELD | {'xMinUm': value})
