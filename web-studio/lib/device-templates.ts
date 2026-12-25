import { deviceSchema } from "./contracts/device";
import type { DeviceConfig, Port, OperatingCase, Objective } from "./contracts/generated";

function port(id: string, centerNm: number, side: Port["side"] = "right"): Port {
  return { id, centerNm, side, widthNm: 450, modes: ["TE0"] };
}
const channel = (port: string) => ({ port, mode: "TE0" as const });
function operating(id = "main", wavelength = 1550): OperatingCase {
  return { id, wavelength, inputs: [{ ...channel("IN"), amplitude: 1, phaseDeg: 0 }] };
}
function target(id: string, kind: Objective["kind"], value: number, output = "OUT", at = "main"): Objective {
  return { id, case: at, kind, outputs: [channel(output)], target: value };
}
const base: DeviceConfig = {
  name: "新建器件", mode: "forward", widthUm: 2.4, heightUm: 3.2, gridNm: 100, minFeatureNm: 150,
  ports: [port("IN", 1600, "left"), port("OUT", 1600)], cases: [operating()],
  guides: [{ id: "guide", start: "IN", end: "OUT", points: [{ xNm: 1200, centerNm: 1600, widthNm: 450 }] }],
};
function bend(mode: "geometry" | "joint"): DeviceConfig {
  return { ...base, name: "偏置弯波导", widthUm: 3.2, gridNm: 80, mode, iterations: 14,
    ports: [port("IN",1200,"left"), port("OUT",2000)],
    guides: [{ id: "bend", start: "IN", end: "OUT", points: [{ xNm: 1600, centerNm: 2000, widthNm: 680 }] }],
    variables: [
      { guide: "bend", point: 0, parameter: "widthNm", lower: 360, upper: 800, unit: "nm" },
      { guide: "bend", point: 0, parameter: "centerNm", lower: 1300, upper: 2200, unit: "nm" },
    ], objectives: [{ ...target("through", "target", 1), tolerance: 0.05 }],
  };
}
const topology: DeviceConfig = { ...base, mode: "topology", iterations: 36, guides: [] };
export function splitter(ratios: number[]): DeviceConfig {
  const count = ratios.length, height = Math.max(3200, count*1100);
  const outputs = ratios.map((_, i) => port(String.fromCharCode(65+i), height/2 + (count-1-2*i)*550));
  const channels = outputs.map(p => channel(p.id));
  return { ...topology, name: `${count} 路分光器`, heightUm: height/1000, ports: [port("IN",height/2,"left"), ...outputs],
    ...(count === 3 ? { iterations: 32, learningRate: 0.01 } : {}), objectives: [
      { id: "split", case: "main", kind: "ratio", outputs: channels, ratios, tolerance: 0.03 },
      { id: "through", case: "main", kind: "min", outputs: channels, target: 0.55, weight: 4 },
    ] };
}
const bits = ["00", "01", "10", "11"];
export const templates = {
  new: base, geometry: bend("geometry"), joint: bend("joint"), equal: splitter([0.5, 0.5]), custom: splitter([0.2, 0.3, 0.5]),
  router: { ...topology, name: "双波长路由器", widthUm: 4, gridNm: 80, minFeatureNm: 100, iterations: 10,
    ports: [port("IN",1600,"left"),port("A",2640),port("B",560)], cases: [operating("1310",1310),operating("1550")],
    objectives: [target("pass1","min",0.9,"A","1310"),target("leak1","max",0,"B","1310"),target("pass2","min",0.9,"B","1550"),target("leak2","max",0,"A","1550")].map(o => ({ ...o, weight: 0.5 })) },
  converter: { ...topology, name: "模式转换器", ports: [port("IN",1400,"left"),{ ...port("OUT",1600), widthNm: 1000, modes: ["TE0","TE1"] }],
    objectives: [{ ...target("convert","min",0.65), outputs: [{ port: "OUT", mode: "TE1" }] }, target("residual","max",0.05)] },
  xor: { ...topology, name: "相干 XOR", iterations: 10, ports: [port("L",2200,"left"),port("R",1000,"left"),port("OUT",1600)],
    cases: bits.map(id => ({ id, wavelength: 1550, normalization: "single", inputs: ["L","R"].map((p,i) => ({ ...channel(p), amplitude: Number(id[i]), phaseDeg: i*180 })) })),
    objectives: bits.map(id => ({ ...target(`state-${id}`,id[0] === id[1] ? "max" : "min",id[0] === id[1] ? 0.03 : 0.36,"OUT",id), threshold: 0.15 })) },
} satisfies Record<string, DeviceConfig>;
export type TemplateId = keyof typeof templates;
export const templateConfig = (key: TemplateId) => deviceSchema.parse(templates[key]);
