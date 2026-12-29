export const APP_VERSION = '2.2.0';

export const getAppVersion = (): string => APP_VERSION;

export const releaseNotes = [
  {
    version: '2.2.0',
    date: '2026-12-28',
    highlights: [
      '全新 VBT 动作测速工作台 Pro：升级为底部主导航第 3 标签，支持 RGB+ZNCC 杠铃片高精度追踪、平滑粘滞点识别、历史对比、轨迹短视频导出与任意训练组关联/补测',
      '全 7 页信息层级重排：首页合一「今日训练」主卡、分析页 3 子 Tab 减负（力量与 PR / 恢复与容量 / 体重与营养）、新增 DOTS / IPF GL 评分与 PR 荣誉墙',
      '新增时间衰减肌群恢复模型、交互式可悬停图表、热身组生成器、手动计划编排器、日历周议程与复制训练到今天、桌面端侧边栏与 ⌘K 快捷指令',
      '云端同步与提醒底层升级：全业务 13 表外键安全行级增量同步（D1 Delta Sync v2）、时光机恢复游标保护、Durable Object 精准休息倒计时推送与 AI SSE 流式输出',
      '体验与稳定性加固：消除 iOS Safari 输入框自动放大、修复设置页 Hook 渲染异常并加入全仓 AST 规则守卫、完善训练中途查看历史时的活跃状态恢复',
    ],
  },
  {
    version: '2.1.0',
    date: '2026-12-25',
    highlights: [
      '运动科学规则全面升级：修复训练中 RPE 边界与减载周防加重、统一排除热身组并补齐连续 RPE 分档',
      '引入 RTS RPE 查表法 1RM 估算、可靠主项样本筛选、1.25 kg 卧推微调配片与反应式砍组数疲劳护栏',
      '落地本地 SSOT 伤病黑名单预警与训练中关节不适红旗标记，覆盖动作选择、录组引导与计划解析预览',
      '新增分析页每周肌群有效组监控、7 日均重趋势、营养目标阶段分化、脂肪生理底线与真实记录覆盖率',
      '重构并扩充至 11 套内置计划库：更名清洗 Adam Powerlifting 33 周、升级真 DUP 与冲峰模板并新增 6 套专项计划（全模板支持 TM 实例化）',
      '新增首次登录 6 步交互式新手引导与「设置 → 新手教程与使用指南」（支持按章节直达与 RPE/RIR 速查表）',
    ],
  },
  {
    version: '2.0.0',
    date: '2026-12-22',
    highlights: [
      '全新 Gemini Spatial Glass 视觉体系、一体式固定哑铃与真实 IPF 校准钢片比例',
      '全面接入 Google AI Studio（Gemini Pro / Flash 自动容灾）与个人教练档案 SSOT 自动注入',
      '新增日历 3 日隔天排期、休息日管理、网页端单日/联动调期弹窗与三入口课次完整预览',
      '升级 Cloudflare R2 时光机历史快照（保留最近 10 份）与练完自动静默推送 Google 表格',
      '修复分析页完成率、肌群全中文化、周肌群覆盖热力图与单次 RPE 1RM 估算',
    ],
  },
  {
    version: '1.5.0',
    date: '2026-05-30',
    highlights: ['新增内容区深色模式，跟随系统深浅色切换', '统一 Web App 状态栏、启动背景与内容区颜色', '优化 PWA 启动与缓存更新，减少深色模式启动闪屏'],
  },
  {
    version: '1.4.0',
    date: '2026-05-29',
    highlights: ['全面汉化：界面支持简体中文，根据设备语言自动切换', '中英文手动切换按钮（设置页标题右侧）', '训练引导、错误提示、AI 周报等全部支持中英双语'],
  },
  {
    version: '1.3.0',
    date: '2026-05-28',
    highlights: ['营养追踪升级：食物数据库 + 宏量计算 + 板块移至1RM下方'],
  },
  {
    version: '1.2.2',
    date: '2026-05-28',
    highlights: ['修复 Reorder 按钮布局超出页面'],
  },
  {
    version: '1.2.1',
    date: '2026-05-28',
    highlights: ['组间休息计时器（完成一组后自动90秒倒计时）'],
  },
  {
    version: '1.2.0',
    date: '2026-05-28',
    highlights: ['组间休息计时器', '数字键盘智能跳转', '肌肉群训练热力图', '训练中拖拽排序动作'],
  },
  {
    version: '1.1.3',
    date: '2026-05-27',
    highlights: ['修复 dock 图标和文字未居中'],
  },
  {
    version: '1.1.2',
    date: '2026-05-27',
    highlights: ['修复悬浮 dock 遮挡页面底部内容'],
  },
  {
    version: '1.1.1',
    date: '2026-05-27',
    highlights: ['修复悬浮 dock 文字显示不全', '新增可点击更新内容记录'],
  },
  {
    version: '1.1.0',
    date: '2026-05-27',
    highlights: ['Program Generator 改为结构化选项', '增加 Stop Active Plan', '升级 GPT 计划生成上下文'],
  },
  {
    version: '1.0.0',
    date: '2026-05-27',
    highlights: ['Cloud Sync、自动备份、Web 导入导出', 'Weekly Review 保存', '训练中本地 RPE 重量建议'],
  },
];
