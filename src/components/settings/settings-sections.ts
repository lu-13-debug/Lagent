import type { LucideIcon } from 'lucide-react';
import { Database, Globe, Info, Settings2, ShieldCheck, Smartphone, Users } from 'lucide-react';

export type SettingsSectionItem = {
  id: string;
  label: string;
  icon: LucideIcon;
  description: string;
  advanced?: boolean;
};

export function buildSettingsSections(runtimeMode: string): SettingsSectionItem[] {
  return [
    { id: 'general', label: '常规', icon: Settings2, description: '外观、默认模型与工作区配置。' },
    { id: 'executors', label: '执行器与权限', icon: ShieldCheck, description: '允许哪些 Agent 执行，以及权限、预算与可访问目录。', advanced: true },
    { id: 'mobile', label: '通知与移动', icon: Smartphone, description: '手机指挥、配对设备与系统通知。' },
    { id: 'connections', label: '连接与远程', icon: Globe, description: '外部 Agent、GitHub 与第二台电脑。', advanced: true },
    { id: 'data', label: '数据与备份', icon: Database, description: '导出、恢复与诊断。', advanced: true },
    { id: 'automation', label: '协作与自动化', icon: Users, description: 'Library、例行任务、市场、IM 与团队房间。', advanced: true },
    ...(runtimeMode === 'cloud' ? [{ id: 'account', label: '账号与安全', icon: ShieldCheck, description: '密码、手机号与登录状态。', advanced: true }] : []),
    { id: 'about', label: '关于', icon: Info, description: '版本与更新。' },
  ];
}
