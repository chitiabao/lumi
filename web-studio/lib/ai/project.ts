import { z } from "zod";
import { chipActions, type ChipProject } from './chip';
import { prepareDeviceAction, type DeviceProject } from "./device";

export const agentModeSchema = z.enum(["review", "plan", "auto"]);
export type AgentMode = z.infer<typeof agentModeSchema>;
export const planSchema = z.strictObject({
  title: z.string().trim().min(1).max(120), steps: z.array(z.string().trim().min(1).max(500)).min(1).max(10),
});

export type StudioProject = DeviceProject | ChipProject;
export function sameProject(base: StudioProject, current: StudioProject) {
  if ('chip' in base || 'chip' in current) return 'chip' in base && 'chip' in current && base.projectId===current.projectId && base.revision===current.revision && base.configVersion===current.configVersion && base.selection===current.selection && base.task.id===current.task.id && base.available===current.available;
  return base.projectId === current.projectId && base.revision === current.revision &&
    base.configVersion === current.configVersion && base.mode === current.mode &&
    base.result?.version === current.result?.version && base.task.id === current.task.id &&
    base.testPending === current.testPending && base.test === current.test && base.testDraft === current.testDraft;
}

export function prepareAction(name: string, input: unknown, mode: AgentMode, base: StudioProject, current: StudioProject) {
  if (mode === "plan") throw new Error("计划模式只允许读取项目和制定计划。");
  if (!sameProject(base, current)) throw new Error("项目已变更，请重新核对后再执行。");
  if ('device' in current) return prepareDeviceAction(name, input, current);
  if (!current.available) throw new Error('请等待当前芯片任务结束。');
  switch(name) {
    case 'configure_chip': return {name, title:'生成 4×4 交换芯片草稿', intent:chipActions.configure_chip.parse(input)} as const;
    case 'update_chip': return {name, title:'修改当前芯片测试与验收规则', patch:chipActions.update_chip.parse(input)} as const;
    case 'replace_model': {
      const {id,version}=chipActions.replace_model.parse(input);
      if (!current.selectedModel) throw new Error('请先选择芯片叶实例。');
      return {name, title:`替换 ${current.selection} 为 ${id} v${version}`, id, version, path:current.selection} as const;
    }
    case 'inspect_chip':
      chipActions.inspect_chip.parse(input);
      return {name, title:'校验当前网表'} as const;
    case 'run_chip':
      chipActions.run_chip.parse(input);
      return {name, title:'保存当前芯片并运行当前测试集'} as const;
    default: throw new Error('未授权的芯片工具。');
  }
}
export type ProjectAction = ReturnType<typeof prepareAction>;
