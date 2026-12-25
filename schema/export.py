import json
import sys
from pathlib import Path

from pydantic import TypeAdapter

from .chip import (ChipLibraryEntry, ChipMatrix, ChipMetric, ChipRequest, ChipRun, ChipSnapshot,
                   ChipBaselineRequest, ChipBaseline, ChipModelChange, ChipModelChangeRequest,
                   ChipModelChangeCreate, ChipModelChangeRunRequest, ChipExtraction, ChipExtractionCreate,
                   ChipExtractionPreflight, ChipExtractionPublish)
from .device import (DeviceProject, DeviceProgress, DeviceRequest, DeviceResult, DeviceSnapshot,
                     DeviceTestRequest, DeviceTestResult)
from .estimate import EstimateRequest, EstimateResponse
from .template import TemplateDetail, TemplateMeta
from .models import Cancelled, Complete, Failed, Health


def contract_schema() -> dict:
    schema = TypeAdapter(
        Health | Complete | Failed | Cancelled
        | EstimateRequest | EstimateResponse | TemplateMeta | TemplateDetail
        | DeviceProject | ChipLibraryEntry | ChipSnapshot | ChipRequest | ChipRun | ChipMatrix | ChipMetric
        | ChipBaselineRequest | ChipBaseline | ChipModelChange | ChipModelChangeRequest
        | ChipModelChangeCreate | ChipModelChangeRunRequest | ChipExtraction | ChipExtractionCreate
        | ChipExtractionPreflight | ChipExtractionPublish
        | DeviceRequest | DeviceResult | DeviceProgress | DeviceSnapshot | DeviceTestRequest | DeviceTestResult
    ).json_schema(mode='serialization')
    schema['title'] = 'StudioContract'
    # 接口省略值为 None 的可选字段。
    for model in schema['$defs'].values():
        for name, field in model['properties'].items():
            if name not in model['required'] and 'anyOf' in field:
                model['properties'][name] = next(t for t in field['anyOf'] if t.get('type') != 'null')
    return schema


if __name__ == '__main__':
    output = json.dumps(contract_schema(), indent=2) + '\n'
    if '--stdout' in sys.argv:
        print(output, end='')
    else:
        Path(__file__).with_name('lumi.schema.json').write_text(output, encoding='utf-8', newline='\n')
