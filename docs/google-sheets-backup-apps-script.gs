/**
 * IronBase -> Google Sheets 一键备份接收脚本 (Apps Script Web App)
 *
 * 使用步骤（约 2 分钟完成，零 OAuth 过期烦恼）：
 * 1. 打开你的 Google 表格《力量训练周期与RPE追踪表（第4-16周）》。
 * 2. 顶部菜单点击「扩展程序」->「Apps Script」。
 * 3. 清空默认代码，把本文件全部内容粘贴进去并保存（Cmd+S）。
 * 4. 左侧点「项目设置（齿轮）」->「脚本属性」->「添加脚本属性」：
 *      属性名：IRONBASE_BACKUP_TOKEN
 *      值：自定义一串随机口令（例如用 openssl rand -hex 24 生成）
 * 5. 右上角点「部署」->「新建部署」-> 类型选「Web 应用」：
 *      - 执行身份：我（你的 Google 账号）
 *      - 谁可以访问：所有人（脚本内部会严格校验 IRONBASE_BACKUP_TOKEN，无口令无法写入）
 *    点击「部署」并授权，复制生成的 Web 应用 URL（https://script.google.com/macros/s/.../exec）。
 * 6. 在本机 backend/ 目录运行以下两条命令把 URL 和口令写入 Cloudflare Worker Secrets：
 *      npx wrangler secret put GOOGLE_SHEETS_WEBHOOK_URL
 *      npx wrangler secret put GOOGLE_SHEETS_WEBHOOK_TOKEN
 *
 * 安全说明：
 * - 本脚本绝对不会修改或覆盖你原有的「Config」页及第 4–19 周历史页！
 * - 只会在同一份表格里自动创建/更新两个专属镜像备份页：
 *     1) IronBase_Config   （当前周期、体重、三大项 1RM 与汇总快照）
 *     2) IronBase_RPE_Log  （全部已完成训练组与 RPE 明细备份）
 */

var CONFIG_SHEET_NAME = 'IronBase_Config';
var LOG_SHEET_NAME = 'IronBase_RPE_Log';

function doPost(e) {
  try {
    var raw = e && e.postData && e.postData.contents ? e.postData.contents : '{}';
    var payload = JSON.parse(raw);

    var expectedToken = PropertiesService.getScriptProperties().getProperty('IRONBASE_BACKUP_TOKEN');
    if (expectedToken && payload.token !== expectedToken) {
      return jsonOut({ ok: false, error: 'Unauthorized backup token' });
    }

    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var configRows = writeConfigBackup_(ss, payload.config || {}, payload.exportedAt || new Date().toISOString());
    var logRows = writeWorkoutLogBackup_(ss, Array.isArray(payload.workoutRows) ? payload.workoutRows : []);

    return jsonOut({
      ok: true,
      configRows: configRows,
      rowsWritten: logRows,
      spreadsheetName: ss.getName(),
      syncedAt: new Date().toISOString(),
    });
  } catch (err) {
    return jsonOut({
      ok: false,
      error: err && err.message ? err.message : String(err),
    });
  }
}

function getOrCreateSheet_(ss, name) {
  var sheet = ss.getSheetByName(name);
  if (!sheet) {
    sheet = ss.insertSheet(name);
  }
  return sheet;
}

function writeConfigBackup_(ss, cfg, exportedAt) {
  var sheet = getOrCreateSheet_(ss, CONFIG_SHEET_NAME);
  var rows = [
    ['配置项 / 字段', 'IronBase 实时快照值', '说明'],
    ['最近同步时间', exportedAt, '由 IronBase 自动镜像备份'],
    ['当前激活计划', cfg.activeProgramName || '未激活', 'IronBase 当前周期'],
    ['当前周期进度', cfg.currentMicrocycle || '—', '周次 / 训练日 / 阶段'],
    ['当前阶段', cfg.currentPhase || '—', 'accumulation / intensification / peaking / deload'],
    ['最新体重 (kg)', cfg.bodyweightKg != null ? cfg.bodyweightKg : '—', 'IronBase 最近一次体重记录'],
    ['深蹲 1RM (kg)', cfg.squat1RM != null ? cfg.squat1RM : '—', '最新推算或设定基准'],
    ['卧推 1RM (kg)', cfg.bench1RM != null ? cfg.bench1RM : '—', '最新推算或设定基准'],
    ['硬拉 1RM (kg)', cfg.deadlift1RM != null ? cfg.deadlift1RM : '—', '最新推算或设定基准'],
    ['三大项总计 (kg)', cfg.total1RM != null ? cfg.total1RM : '—', 'SBD 总成绩'],
    ['累计训练课次', cfg.totalSessions != null ? cfg.totalSessions : 0, '本地已完成训练总数'],
    ['计划库数量', cfg.totalPrograms != null ? cfg.totalPrograms : 0, 'IronBase 本地计划总数'],
    ['下背伤病红线', cfg.injuryStatus || '—', 'AI 教练 SSOT 实时约束'],
    ['严格禁用黑名单', cfg.blacklistExercises || '—', '100% 强制剔除动作'],
    ['RPE 与减载铁律', cfg.rpeDeloadRules || '—', '自动触发反应式减载准则'],
  ];

  sheet.clearContents();
  sheet.getRange(1, 1, rows.length, 3).setValues(rows);
  sheet.setFrozenRows(1);
  sheet.getRange(1, 1, 1, 3).setFontWeight('bold').setBackground('#E8F0FE');
  return rows.length - 1;
}

function writeWorkoutLogBackup_(ss, workoutRows) {
  var sheet = getOrCreateSheet_(ss, LOG_SHEET_NAME);
  var header = [
    '日期',
    '周期 / 课次',
    '动作名称',
    '动作类型',
    '组号',
    '计划重量(kg)',
    '实际重量(kg)',
    '计划次数',
    '实际次数',
    '计划RPE',
    '实际RPE',
    '组吨位(kg)',
    '备注',
    'SessionID',
  ];

  var values = [header];
  for (var i = 0; i < workoutRows.length; i++) {
    var r = workoutRows[i] || {};
    values.push([
      r.date || '',
      r.programContext || '',
      r.exerciseName || '',
      r.role || '',
      r.setNumber != null ? r.setNumber : '',
      r.plannedWeight != null ? r.plannedWeight : '',
      r.actualWeight != null ? r.actualWeight : '',
      r.plannedReps != null ? r.plannedReps : '',
      r.actualReps != null ? r.actualReps : '',
      r.plannedRpe != null ? r.plannedRpe : '',
      r.actualRpe != null ? r.actualRpe : '',
      r.setVolume != null ? r.setVolume : '',
      r.notes || '',
      r.sessionId || '',
    ]);
  }

  sheet.clearContents();
  sheet.getRange(1, 1, values.length, header.length).setValues(values);
  sheet.setFrozenRows(1);
  sheet.getRange(1, 1, 1, header.length).setFontWeight('bold').setBackground('#E8F0FE');
  return workoutRows.length;
}

function jsonOut(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}
