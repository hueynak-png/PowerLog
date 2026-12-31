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
 * - 鉴权采用严格 fail-closed：未配置 IRONBASE_BACKUP_TOKEN 时拒绝所有请求。
 * - 所有写入表格的用户来源字符串均经过公式注入消毒，防止被 Google Sheets 当作公式执行。
 * - 空训练日志载荷默认不会清空已有历史镜像，避免误清空。
 */

var CONFIG_SHEET_NAME = 'IronBase_Config';
var LOG_SHEET_NAME = 'IronBase_RPE_Log';

/**
 * 公式注入消毒：
 * Google Sheets 会把以 = + - @ 或制表符/回车开头的文本识别为公式。
 * 对这类字符串添加前导单引号，强制按纯文本写入，防止用户备注/动作名被解析为公式执行。
 * 非字符串或普通字符串原样返回。
 */
function sanitizeCell_(value) {
  if (typeof value === 'string' && /^[\s]*[=+\-@\t\r]/.test(value)) {
    return '\'' + value;
  }
  return value;
}

function sanitizeNumericOrTextCell_(value) {
  if (value == null || value === '') return '';
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : '';
  }
  if (typeof value === 'boolean') {
    return value;
  }
  if (typeof value === 'string') {
    return sanitizeCell_(value);
  }
  throw new Error('Invalid non-scalar cell value in workout log payload');
}

function validatePlainObject_(value, label) {
  if (value == null || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(label + ' must be a plain object');
  }
}

function doPost(e) {
  try {
    var raw = e && e.postData && e.postData.contents ? e.postData.contents : '{}';
    var payload = JSON.parse(raw);

    // 鉴权严格 fail-closed：未配置服务端口令时直接拒绝，避免无口令可写入。
    var expectedToken = PropertiesService.getScriptProperties().getProperty('IRONBASE_BACKUP_TOKEN');
    if (!expectedToken || String(expectedToken).trim() === '') {
      return jsonOut({ ok: false, error: 'Server backup token is not configured (missing IRONBASE_BACKUP_TOKEN)' });
    }
    // 请求口令必须是字符串且与配置口令完全一致。
    if (!payload || typeof payload.token !== 'string' || payload.token !== expectedToken) {
      return jsonOut({ ok: false, error: 'Unauthorized backup token' });
    }

    var allowEmpty = payload.allowEmpty === true;
    var configPayload = payload.config != null ? payload.config : {};
    validatePlainObject_(configPayload, 'config');
    if (payload.workoutRows != null && !Array.isArray(payload.workoutRows)) {
      throw new Error('workoutRows must be an array');
    }
    var workoutRowsPayload = Array.isArray(payload.workoutRows) ? payload.workoutRows : [];
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var configRows = writeConfigBackup_(ss, configPayload, payload.exportedAt || new Date().toISOString());
    var logResult = writeWorkoutLogBackup_(ss, workoutRowsPayload, allowEmpty);

    var response = {
      ok: true,
      configRows: configRows,
      rowsWritten: logResult.rowsWritten,
      spreadsheetName: ss.getName(),
      syncedAt: new Date().toISOString(),
    };
    // 当空载荷被保护性跳过时，在响应中提示调用方。
    if (logResult.skippedEmptyLogOverwrite) {
      response.skippedEmptyLogOverwrite = true;
    }
    return jsonOut(response);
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
  // 所有用户来源字段统一经过 sanitizeCell_ 消毒，防止公式注入。
  var rows = [
    ['配置项 / 字段', 'IronBase 实时快照值', '说明'],
    ['最近同步时间', sanitizeCell_(exportedAt), '由 IronBase 自动镜像备份'],
    ['当前激活计划', sanitizeCell_(cfg.activeProgramName || '未激活'), 'IronBase 当前周期'],
    ['当前周期进度', sanitizeCell_(cfg.currentMicrocycle || '—'), '周次 / 训练日 / 阶段'],
    ['当前阶段', sanitizeCell_(cfg.currentPhase || '—'), 'accumulation / intensification / peaking / deload'],
    ['最新体重 (kg)', sanitizeCell_(cfg.bodyweightKg != null ? cfg.bodyweightKg : '—'), 'IronBase 最近一次体重记录'],
    ['深蹲 1RM (kg)', sanitizeCell_(cfg.squat1RM != null ? cfg.squat1RM : '—'), '最新推算或设定基准'],
    ['卧推 1RM (kg)', sanitizeCell_(cfg.bench1RM != null ? cfg.bench1RM : '—'), '最新推算或设定基准'],
    ['硬拉 1RM (kg)', sanitizeCell_(cfg.deadlift1RM != null ? cfg.deadlift1RM : '—'), '最新推算或设定基准'],
    ['三大项总计 (kg)', sanitizeCell_(cfg.total1RM != null ? cfg.total1RM : '—'), 'SBD 总成绩'],
    ['累计训练课次', sanitizeCell_(cfg.totalSessions != null ? cfg.totalSessions : 0), '本地已完成训练总数'],
    ['计划库数量', sanitizeCell_(cfg.totalPrograms != null ? cfg.totalPrograms : 0), 'IronBase 本地计划总数'],
    ['下背伤病红线', sanitizeCell_(cfg.injuryStatus || '—'), 'AI 教练 SSOT 实时约束'],
    ['严格禁用黑名单', sanitizeCell_(cfg.blacklistExercises || '—'), '100% 强制剔除动作'],
    ['RPE 与减载铁律', sanitizeCell_(cfg.rpeDeloadRules || '—'), '自动触发反应式减载准则'],
  ];

  sheet.clearContents();
  sheet.getRange(1, 1, rows.length, 3).setValues(rows);
  sheet.setFrozenRows(1);
  sheet.getRange(1, 1, 1, 3).setFontWeight('bold').setBackground('#E8F0FE');
  return rows.length - 1;
}

/**
 * 写入训练日志镜像。
 * 返回值：{ rowsWritten: number, skippedEmptyLogOverwrite: boolean }
 * 防误清空保护：空载荷且未显式 allowEmpty 时，若已有历史数据则保留原数据并跳过清空。
 */
function writeWorkoutLogBackup_(ss, workoutRows, allowEmpty) {
  var sheet = getOrCreateSheet_(ss, LOG_SHEET_NAME);
  var result = {
    rowsWritten: 0,
    skippedEmptyLogOverwrite: false,
  };

  // 防止异常空载荷清空已有历史镜像：保留原数据并返回现有数据行数。
  if (workoutRows.length === 0 && allowEmpty !== true && sheet.getLastRow() > 1) {
    result.rowsWritten = sheet.getLastRow() - 1;
    result.skippedEmptyLogOverwrite = true;
    return result;
  }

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
    var r = workoutRows[i];
    validatePlainObject_(r, 'workoutRows[' + i + ']');
    values.push([
      sanitizeCell_(r.date || ''),
      sanitizeCell_(r.programContext || ''),
      sanitizeCell_(r.exerciseName || ''),
      sanitizeCell_(r.role || ''),
      sanitizeNumericOrTextCell_(r.setNumber),
      sanitizeNumericOrTextCell_(r.plannedWeight),
      sanitizeNumericOrTextCell_(r.actualWeight),
      sanitizeNumericOrTextCell_(r.plannedReps),
      sanitizeNumericOrTextCell_(r.actualReps),
      sanitizeNumericOrTextCell_(r.plannedRpe),
      sanitizeNumericOrTextCell_(r.actualRpe),
      sanitizeNumericOrTextCell_(r.setVolume),
      sanitizeCell_(r.notes || ''),
      sanitizeCell_(r.sessionId || ''),
    ]);
  }

  sheet.clearContents();
  sheet.getRange(1, 1, values.length, header.length).setValues(values);
  sheet.setFrozenRows(1);
  sheet.getRange(1, 1, 1, header.length).setFontWeight('bold').setBackground('#E8F0FE');
  result.rowsWritten = workoutRows.length;
  return result;
}

function jsonOut(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}
