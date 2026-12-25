import pytest

from engine.examples import bend, converter, router, splitter, xor
from engine.ports import layout, validate_modes
from engine.design import Design


@pytest.mark.parametrize('config,design,full', [
    (bend(), (40, 40), (92, 76)), (converter(), (24, 32), (70, 66)),
    (xor(), (24, 32), (70, 66)), (router(), (50, 40), (102, 76)),
    *[(dict(splitter((.2, .3, .5)), gridNm=grid, iterations=32, learningRate=.01), shape, padded)
      for grid, shape, padded in [(100, (24, 33), (70, 67)), (80, (30, 41), (82, 77)),
                                  (50, (48, 66), (132, 124)), (40, (60, 82), (164, 154)),
                                  (35, (69, 94), (189, 178))]],
])
def test_physical_layout_independent_of_budget(config, design, full):
    g = layout(config)
    assert (g.shape, g.full_shape) == (design, full)
    Design(config, g)
    validate_modes(config, g)


def test_port_width_conflict():
    config = router()
    config['ports'][1]['widthNm'] = 200
    with pytest.raises(ValueError, match='四个网格'):
        layout(config)
