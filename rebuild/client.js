/**
 * MSE 的原生设置页和插件详情。设置通过宿主 ConfigForm 写入，学习状态由 Remote 读取。
 */
window.__ModuleLoader__.load({ id: '@missher/dsh-mse-learning', factory: (require) => {
  const React = require('react')
  // Keep the host components for keyboard navigation, focus rings and theme tokens.
  const {
    Button, IconChevronRightOutlineRegular, Input, StateDot, Switch,
  } = require('@deepseek-ai/dsh-client-ui-primitives')
  const h = React.createElement
  const NS = 'mse-learning'
  const BUNDLE = '@missher/dsh-mse-learning'
  const SETTINGS_ID = 'mse-learning'
  const RECALL_TOKEN_MIN = 128
  const RECALL_TOKEN_MAX = 16384
  const TABS = ['overview', 'lessons', 'recall', 'tasks', 'usage', 'activity']
  const tabLabel = (id, dict) => id === 'overview' ? dict.tabOverview : id === 'lessons' ? dict.tabLessons
    : id === 'recall' ? dict.tabRecall : id === 'tasks' ? dict.tabTasks
      : id === 'activity' ? dict.tabActivity : dict.tabUsage

  // rc.4 $mount takes a FULL contribution {package, descriptors}; these mirror the package's
  // Host typert manifest (rebuild/typert.mjs) — the same methods the real gateway reflects.
  const passthrough = () => ({ parse: value => value })
  const descriptor = (service, method, requestType, resultType) => ({
    id: `${BUNDLE}#${service}/${method}`, service, namespace: service, method,
    invocation: { kind: 'direct' },
    parameters: [{ name: 'input', wire: 'input', source: 'json', acceptsUndefined: true,
      codec: { mode: 'strict', typeSymbol: `${BUNDLE}/types#${requestType}`, create: passthrough } }],
    result: { mode: 'strict', typeSymbol: `${BUNDLE}/types#${resultType}`, create: passthrough },
    sourceLocation: { file: 'rebuild/remote.mjs', line: 1, column: 1 },
  })
  const STATUS_CONTRIB = { package: BUNDLE,
    descriptors: ['status'].map(method => descriptor('mseRebuildStatus', method,
      'MseRebuildStatusRequest', 'MseRebuildStatusView')) }
  // A second contribution MUST carry a different package label; the label is local identity.
  const CONTROL_CONTRIB = { package: `${BUNDLE}-control`,
    descriptors: ['pause', 'retryRequest', 'runCheck', 'experiment'].map(method => descriptor('mseRebuildControl', method,
      'MseRebuildControlRequest', 'MseRebuildControlResult')) }

  const zh = {
    back: '返回', decrease: '减少', increase: '增加', invalidTime: '请输入整点时间，例如 09:00。',
    more: '模型与详情', info: '更多信息', unsaved: '有未保存的修改', modelUse: '用于复盘和提炼经验',
    learningHelp: '从纠正和具体失败中提炼经验。', settingsTitle: '自我进化', runtimeGroup: '学习与召回', scheduleGroup: '后台任务',
    librarySize: '学习库 · {count} 条', budgetHint: '控制每轮经验占用的上下文。',
    tabOverview: '常规', tabLessons: '经验', tabRecall: '召回', tabTasks: '任务', tabUsage: '学习状态',
    tabActivity: '活动',
    learningCount: '{count} 条在用经验', learningWindow: '按每条经验的当前修订版统计',
    learningInjected: '曾随召回注入', learningChecked: '有客观检查通过记录',
    learningNoEntries: '暂无在用经验', learningPending: '待整理纠正', learningInFlight: '未结后台请求',
    learningReceiptTitle: '近期注入回执', learningNoReceipts: '暂无注入回执',
    learningUnsettled: '待结算',
    activityTitle: '活动', activityToday: '今天新增', activityWeek: '本周新增',
    activityRetained: '当前保留', activityEntries: '条', activityDay: '每日', activityWeekMode: '每周',
    activityTotal: '累计', activityChart: '活动热力图',
    activityRule: '规则', activityLesson: '经验', activityDigest: '总结',
    activityHistoryNote: '按保留记录的创建时间统计。',
    activityDetails: '统计口径', activityImported: '导入记录', activityUnknown: '创建时间无效',
    activityFuture: '未来记录（未计入新增）', activityBeforeWindow: '一年窗口前',
    activityCumulativeThrough: '累计至', activityColorLabel: '活动配色', activityColorMenu: '配色',
    activityHeading: '学习活动', closeColors: '收起配色', activityLess: '少', activityMore: '多', activityWindow: '近 365 天',
    activityThemeColor: '跟随主题', activityVioletColor: '暮紫', activityBlueColor: '湖蓝',
    activityTealColor: '青绿', activityAmberColor: '暖金', activityRoseColor: '烟粉',
    activityCustomColor: '自定义颜色…',
    activityDayTooltip: '{date} · {count} 条', activityWeekTooltip: '{start} — {end} · {count} 条',
    activityTotalTooltip: '截至 {date} 累计 · {count} 条',
    adaptiveCandidates: '自适应候选', adaptiveNoCandidates: '暂无候选',
    adaptiveObserving: '观察中', adaptiveApproved: '已启用', adaptiveIsolated: '已停用',
    adaptiveLegacy: '旧版策略（不继承分数）', adaptiveTarget: '目标版本',
    adaptiveSource: '来源许可', adaptiveSourceYes: '有效', adaptiveSourceNo: '未获许可',
    adaptiveSourceUnknown: '无法确认', adaptiveReplay: '回放', adaptiveGain: '独立命中',
    adaptiveControl: '无关对照', adaptiveBlockers: '当前原因', adaptiveSuccessor: '已有新版后继，旧版证据不计入。',
    adaptiveTargetCurrent: '当前版本', adaptiveTargetChanged: '版本已变化', adaptiveTargetRetired: '已停用',
    adaptiveTargetRevision: '待修订',
    refresh: '刷新', loading: '读取中…',
    statusUnreadable: '状态不可读', lastRead: '上次数据',
    storageInvalidMemory: '学习库内容校验失败，已暂停读写与后台学习。',
    storageInvalidStore: '学习库文件或目录不安全，已暂停读写与后台学习。',
    storageUnavailable: '学习库当前不可读写，后台学习已暂停。',
    storageCapacity: '学习库容量已满，旧数据已保留，新条目暂缓保存。',
    storageDurability: '最近一次写入已提交，但持久化尚未确认。',
    storageBusy: '另一进程正在写入，本次写入已跳过。',
    storageWarning: '学习库状态',
    effectiveRunning: '运行中', effectivePaused: '已暂停', effectiveOff: '已关闭',
    learning: '自动学习', pauseControl: '复盘与总结',
    pause: '暂停', resume: '恢复',
    settingsSaveFailed: '保存失败，请重试。', saveSetting: '保存', cancelSetting: '取消',
    saveSettings: '保存设置', cancelChanges: '取消修改',
    wakeInterval: '空闲检查间隔', minuteUnit: '分钟', invalidWake: '请输入 1–60 分钟。',
    dailyHour: '每日总结时间', dailyLocalTime: '按本机整点，空闲时运行',
    recallBytes: '每轮召回上限', recallTokenUnit: 'Token',
    recallTokenEstimate: 'Token 估算',
    recallLegacyActive: '旧设置仍生效：{bytes} B（当前字节上限 {effective} B）；保存 Token 值后切换。',
    recallTokenRange: '请输入 128–16384 的整数 Token。',
    adaptiveByteEvidence: '旧版字节证据（≤768 B）',
    modelSettings: '后台模型', modelFromSource: '随来源会话', modelProvider: '服务商 ID',
    modelId: '模型 ID', reasoningEffort: '推理强度', defaultEffort: '默认',
    effortLow: '低', effortMedium: '中', effortHigh: '高',
    invalidModel: '请同时填写服务商 ID 和模型 ID，或将两项留空。',
    modelLimit: '服务商最多 32 字符，模型最多 64 字符。',
    modelNote: '服务商和模型都留空时，沿用来源会话的模型。',
    dailySection: '每日总结', costHint: '后台调用模型可能产生费用。',
    moreHow: '关闭或暂停学习后，已有经验仍可召回。',
    entriesSection: '规则与经验',
    filterType: '类型', filterStatus: '状态', allOption: '全部',
    typeRule: '用户规则', typeLesson: '失败经验', typeDigest: '每日总结',
    statusActive: '生效', statusSuperseded: '已被新版取代',
    version: '版本', scope: '范围', scopeGlobal: '全局', scopeScoped: '仅本项目',
    fixSteps: '修复步骤', checkMethod: '检查办法', injectedCount: '注入', recurrenceCount: '复发',
    evidenceHash: '证据指纹', updatedAt: '更新于', applicabilityLine: '适用情形',
    versionWindowLabel: '当前版窗口', coverageComplete: '完整（该版建立后全程）',
    coverageSinceUpgrade: '仅升级后（此前版本归属未知）',
    windowInjected: '本版注入', windowChecks: '本版检查通过/失败',
    recentRevisionLabel: '最近修订原因', recentRevisionNone: '暂无修订',
    modeGuard: '警示', modeMethod: '方法', modeLegacy: '旧格式回执',
    recallSection: '注入记录',
    offeredVersions: '提供版本', outcomeUnknown: '未判定', outcomeCompleted: '完成', outcomeAborted: '中止',
    outcomeVerified: '检查通过', outcomeFailed: '存在失败', outcomeCancelled: '已取消',
    rsiPersisted: '最近持久化决定', rsiRuntime: '最近运行记录', rsiNone: '暂无记录',
    rsiStageAdmission: '来源检查', rsiStageProbe: '探针', rsiStageToolResult: '工具结果',
    rsiStagePending: '待结算', rsiStageSettled: '回合结算',
    rsiResultCreated: '已建立策略', rsiResultHoldout: '独立命中', rsiResultMiss: '同题漏配',
    rsiResultControl: '负向对照',
    rsiResultApproved: '已批准', rsiResultRejected: '已拒绝', rsiResultIsolated: '已隔离',
    rsiResultUnknown: '未知', rsiResultFeatureRefused: '特征不足',
    rsiReasonProbeCreated: '已记录真实探针', rsiReasonFailureAdmitted: '失败证据已接纳',
    rsiReasonFailureDuplicate: '重复失败证据', rsiReasonFailureRejected: '失败证据未接纳',
    rsiReasonSourceRefused: '来源不再获准', rsiReasonMaterialRefused: '材料被拒绝',
    rsiReasonOutputIncomplete: '工具输出不完整', rsiReasonCancelled: '工具调用已取消',
    rsiReasonNoFailure: '没有工具失败', rsiReasonPendingSignal: '等待结算',
    rsiReasonNoPendingSignal: '没有待结算信号', rsiReasonStorageUnavailable: '学习库暂不可读',
    rsiReasonNoDecision: '没有自适应决定', rsiReasonUnknownOutcome: '客观结果未知',
    rsiReasonUniqueNative: '唯一原生失败匹配', rsiReasonIndependentSame: '独立同类命中',
    rsiReasonSameSession: '会话或任务重复', rsiReasonCompeting: '其他方法解释了失败',
    rsiReasonRecurrence: '同类失败复发', rsiReasonCheckerFailure: '原生检查失败',
    rsiReasonCancelledUnknown: '取消或结果未知', rsiReasonSourceRevoked: '来源许可撤销',
    rsiReasonMaterialRevoked: '材料许可撤销', rsiReasonPolicyStale: '策略版本失效',
    rsiReasonInsufficientFeatures: '安全特征不足', rsiReasonAlreadyTracked: '策略已跟踪',
    rsiReasonNotAdditive: '没有新增价值', rsiReasonAmbiguousFailure: '失败目标不唯一',
    rsiReasonBaselineExplains: '基线经验已解释失败', rsiReasonStaleProbe: '探针已过期',
    rsiReasonProbeCapacity: '探针容量已满', rsiReasonUnmatchedObjective: '目标不匹配',
    rsiReasonAwaitingControl: '等待负向对照', rsiReasonStrategyDisabled: '策略已停用',
    rsiReasonRevisionLimit: '策略修订次数已满', rsiReasonSameMechanism: '修订机制重复',
    rsiReasonPolicyCapacity: '当前或验证中的策略已占满名额',
    rsiReasonCounterexampleChild: '反例修订已建立',
    settledYes: '已结算', settledNo: '在途', historicalEntry: '历史经验', fullId: '完整标识',
    summaryLabel: '摘要', requestLabel: '请求标识', rawCode: '原始结果码',
    tasksSection: '后台请求', retryGuide: '重试规则',
    tasksHint: '已知费用的截断仅自动重试一次。未知费用不重发。',
    inFlightNow: '在途', waitReasonLine: '等待原因', unknownCostHeld: '未知费用保留',
    taskKindReflect: '反思', taskKindRevise: '修订', taskKindDigest: '每日总结', taskKindExtract: '纠正提取',
    taskStatusSettled: '已结算', taskStatusRunning: '在途',
    usageTokens: '已知 tokens', usageCalls: '调用', usageUnknownCost: '未知费用',
    usageTotalRequests: '请求总数', usageSettled: '已结算',
    usageAuditSection: '近 24 小时用量',
    correctionsSection: '纠正提取',
    collectionScopeTitle: '采集范围',
    collectionWorkspaces: '注册工作区', collectionSkipped: '最近跳过', collectionNone: '无跳过记录',
    collectionUnknown: '未知', revisionsSection: '最近规则变更', revisionRetired: '停用',
    revisionNone: '暂无规则变更',
    correctionsFullTitle: '保存规则说明',
    correctionsFull: '可复用纠正在核对原话和范围后保存。临时要求只留回合记录。',
    saved: '已保存', pendingCorr: '待处理', dispatchedCorr: '提取中', ignoredReasons: '忽略原因',
    correctionsDecision: '最近决定', corrDurable: '长期', corrOneOff: '临时', corrUncertain: '长期性不明',
    corrGlobal: '全局', corrProject: '项目', corrScopeUnknown: '范围不明',
    corrSaved: '保存', corrIgnored: '忽略', corrContextOmitted: '上下文省略',
    existingSection: '现存经验', existingInjected: '注入合计',
    existingRecurrences: '复发合计', goLessons: '查看经验',
    auditedRetry: '审计重试', auditedRetryHint: '重试可能计费。',
    noEntries: '暂无经验。', noRecall: '暂无注入记录。', noTasks: '暂无后台请求。',
    lastSummaryLine: '总结', dailyState: '每日状态', lastDoneDay: '最后完成日', backlogDays: '待补日',
    dailyPartialLine: '部分完成（未核验来源的事实已安全排除）', dailyExcludedLine: '排除',
    nextStepLabel: '下一步', outputBytesLabel: '输出字节', finishKindLabel: '终止原因',
    verdictLabel: '输出诊断',
    reasoningSpace: '生成达到上限、未收到正文（可能用于推理）',
    daysProcessed: '已处理日', none: '无',
  }
  const en = {
    back: 'Back', decrease: 'Decrease', increase: 'Increase', invalidTime: 'Enter a whole hour, e.g. 09:00.',
    more: 'Model and details', info: 'More information', unsaved: 'Unsaved changes', modelUse: 'For reviews and extracting lessons',
    learningHelp: 'Learn from corrections and specific failures.', settingsTitle: 'Self-evolution', runtimeGroup: 'Learning and recall', scheduleGroup: 'Background tasks',
    librarySize: 'Library · {count}', budgetHint: 'Limit how much context recalled entries use each turn.',
    tabOverview: 'Overview', tabLessons: 'Lessons', tabRecall: 'Recall', tabTasks: 'Tasks',
    tabUsage: 'Learning', tabActivity: 'Activity', refresh: 'Refresh', loading: 'Loading…',
    learningCount: '{count} active entries', learningWindow: 'Counts use the current revision of each entry',
    learningInjected: 'Injected during recall', learningChecked: 'With a passed objective check',
    learningNoEntries: 'No active entries yet', learningPending: 'Pending corrections',
    learningInFlight: 'Unsettled background requests', learningReceiptTitle: 'Recent injection receipts',
    learningNoReceipts: 'No injection receipts yet', learningUnsettled: 'Unsettled',
    statusUnreadable: 'Status unavailable', lastRead: 'Last read',
    storageInvalidMemory: 'Memory validation failed. Writes and background learning are paused.',
    storageInvalidStore: 'Memory path is unsafe. Writes and background learning are paused.',
    storageUnavailable: 'Memory is unavailable. Background learning is paused.',
    storageCapacity: 'Memory is full. Existing data is kept; new entries are on hold.',
    storageDurability: 'The latest write committed, but durability is unconfirmed.',
    storageBusy: 'Another process is writing. This write was skipped.', storageWarning: 'Memory status',
    effectiveRunning: 'Running', effectivePaused: 'Paused', effectiveOff: 'Off',
    learning: 'Automatic learning', pauseControl: 'Reviews and summaries', pause: 'Pause', resume: 'Resume',
    settingsSaveFailed: 'Save failed. Try again.', saveSetting: 'Save',
    cancelSetting: 'Cancel', saveSettings: 'Save settings', cancelChanges: 'Cancel changes',
    wakeInterval: 'Idle check interval', minuteUnit: 'min',
    invalidWake: 'Enter 1–60 minutes.', dailyHour: 'Daily summary time',
    dailyLocalTime: 'Local time, on the hour when idle', recallBytes: 'Per-turn recall limit',
    recallTokenUnit: 'Token', recallTokenEstimate: 'Token estimate',
    recallLegacyActive: 'The legacy {bytes} B setting remains active (current byte cap {effective} B) until a Token value is saved.',
    recallTokenRange: 'Enter an integer Token budget from 128 to 16384.',
    adaptiveByteEvidence: 'Legacy byte evidence (≤768 B)',
    modelSettings: 'Background model', modelFromSource: 'Source session', modelProvider: 'Provider ID',
    modelId: 'Model ID', reasoningEffort: 'Reasoning effort', defaultEffort: 'Auto',
    effortLow: 'Low', effortMedium: 'Med', effortHigh: 'High',
    invalidModel: 'Enter both IDs or leave both blank.',
    modelLimit: 'Provider IDs are limited to 32 characters, model IDs to 64.',
    modelNote: 'Leave both IDs blank to use the source session model.',
    dailySection: 'Daily summary', costHint: 'Background model calls may incur charges.',
    moreHow: 'Existing lessons are still recalled when learning is paused or off.',
    entriesSection: 'Rules and lessons',
    filterType: 'Type', filterStatus: 'Status', allOption: 'All', typeRule: 'User rule',
    typeLesson: 'Lesson', typeDigest: 'Daily summary', statusActive: 'Active', statusSuperseded: 'Superseded',
    version: 'Version', scope: 'Scope', scopeGlobal: 'Global', scopeScoped: 'This project',
    fixSteps: 'Fix steps', checkMethod: 'Verification', injectedCount: 'Offered', recurrenceCount: 'Recurrences',
    evidenceHash: 'Evidence ID', updatedAt: 'Updated', applicabilityLine: 'Applies when',
    versionWindowLabel: 'Current version', coverageComplete: 'Complete since this version was created',
    coverageSinceUpgrade: 'Since upgrade only; older version attribution is unknown',
    windowInjected: 'Current version offers', windowChecks: 'Current version checks (pass/fail)',
    recentRevisionLabel: 'Latest revision', recentRevisionNone: 'No revisions',
    modeGuard: 'Warning', modeMethod: 'Method', modeLegacy: 'Legacy receipt', recallSection: 'Recall receipts',
    offeredVersions: 'Versions offered',
    outcomeUnknown: 'Unknown', outcomeCompleted: 'Completed', outcomeAborted: 'Aborted',
    outcomeVerified: 'Verified', outcomeFailed: 'Failed', outcomeCancelled: 'Cancelled',
    rsiPersisted: 'Recent saved decisions', rsiRuntime: 'Recent runtime events', rsiNone: 'No records',
    rsiStageAdmission: 'Source check', rsiStageProbe: 'Probe', rsiStageToolResult: 'Tool result',
    rsiStagePending: 'Pending', rsiStageSettled: 'Settled', rsiResultCreated: 'Policy created',
    rsiResultHoldout: 'Independent hit', rsiResultMiss: 'Same objective missed',
    rsiResultControl: 'Negative control', rsiResultApproved: 'Approved',
    rsiResultRejected: 'Rejected', rsiResultIsolated: 'Isolated', rsiResultUnknown: 'Unknown',
    rsiResultFeatureRefused: 'Insufficient features', rsiReasonProbeCreated: 'Real probe recorded',
    rsiReasonFailureAdmitted: 'Failure evidence accepted', rsiReasonFailureDuplicate: 'Duplicate failure evidence',
    rsiReasonFailureRejected: 'Failure evidence rejected', rsiReasonSourceRefused: 'Source no longer admitted',
    rsiReasonMaterialRefused: 'Material rejected', rsiReasonOutputIncomplete: 'Tool output incomplete',
    rsiReasonCancelled: 'Tool call cancelled', rsiReasonNoFailure: 'No tool failure',
    rsiReasonPendingSignal: 'Awaiting settlement', rsiReasonNoPendingSignal: 'No pending signal',
    rsiReasonStorageUnavailable: 'Memory unavailable', rsiReasonNoDecision: 'No adaptive decision',
    rsiReasonUnknownOutcome: 'Outcome unknown', rsiReasonUniqueNative: 'Unique native failure match',
    rsiReasonIndependentSame: 'Independent same-objective hit', rsiReasonSameSession: 'Repeated session or task',
    rsiReasonCompeting: 'Another method explains the failure', rsiReasonRecurrence: 'Same failure recurred',
    rsiReasonCheckerFailure: 'Native check failed', rsiReasonCancelledUnknown: 'Cancelled or unknown result',
    rsiReasonSourceRevoked: 'Source permission revoked', rsiReasonMaterialRevoked: 'Material permission revoked',
    rsiReasonPolicyStale: 'Policy version is stale', rsiReasonInsufficientFeatures: 'Insufficient safe features',
    rsiReasonAlreadyTracked: 'Policy already tracked', rsiReasonNotAdditive: 'No added value',
    rsiReasonAmbiguousFailure: 'Failure target is ambiguous', rsiReasonBaselineExplains: 'Baseline explains failure',
    rsiReasonStaleProbe: 'Probe expired', rsiReasonProbeCapacity: 'Probe capacity reached',
    rsiReasonUnmatchedObjective: 'Objective did not match', rsiReasonAwaitingControl: 'Awaiting negative control',
    rsiReasonStrategyDisabled: 'Strategy disabled', rsiReasonRevisionLimit: 'Revision limit reached',
    rsiReasonSameMechanism: 'Repeated revision mechanism',
    rsiReasonPolicyCapacity: 'Current or in-validation policies occupy all slots',
    rsiReasonCounterexampleChild: 'Counterexample revision created',
    settledYes: 'Settled', settledNo: 'In progress', historicalEntry: 'Historical lesson', fullId: 'Full ID',
    summaryLabel: 'Summary', requestLabel: 'Request ID', rawCode: 'Result code',
    tasksSection: 'Background requests', retryGuide: 'Retry rules',
    tasksHint: 'One automatic retry for known-cost truncation. Unknown-cost calls stay on hold.',
    inFlightNow: 'In flight', waitReasonLine: 'Waiting', unknownCostHeld: 'Unknown cost held',
    taskKindReflect: 'Reflection', taskKindRevise: 'Revision', taskKindDigest: 'Daily summary',
    taskKindExtract: 'Correction extraction', taskStatusSettled: 'Settled', taskStatusRunning: 'In progress',
    usageTokens: 'Known tokens', usageCalls: 'Calls', usageUnknownCost: 'Unknown cost',
    usageTotalRequests: 'Requests / settled', usageSettled: 'settled',
    usageAuditSection: 'Usage (last 24 hours)',
    correctionsSection: 'Correction extraction',
    collectionScopeTitle: 'Collection scope', collectionWorkspaces: 'Registered workspaces',
    collectionSkipped: 'Recently skipped', collectionNone: 'No skipped events', collectionUnknown: 'Unknown',
    revisionsSection: 'Recent rule changes', revisionRetired: 'Retired', revisionNone: 'No rule changes',
    correctionsFullTitle: 'Rule saving', correctionsFull: 'Reusable corrections are checked for wording and scope. One-off requests stay with their turn.',
    saved: 'Saved', pendingCorr: 'Pending', dispatchedCorr: 'Extracting', ignoredReasons: 'Ignored because',
    correctionsDecision: 'Recent decisions', corrDurable: 'Reusable', corrOneOff: 'One-off',
    corrUncertain: 'Uncertain', corrGlobal: 'Global', corrProject: 'Project', corrScopeUnknown: 'Scope unknown',
    corrSaved: 'Saved', corrIgnored: 'Ignored', corrContextOmitted: 'Context omitted',
    existingSection: 'Retained entries', existingInjected: 'Offers',
    existingRecurrences: 'Recurrences', goLessons: 'View lessons',
    auditedRetry: 'Audited retry',
    auditedRetryHint: 'Retries may incur charges.',
    noEntries: 'No entries.', noRecall: 'No recall receipts.', noTasks: 'No background requests.',
    lastSummaryLine: 'Summary', dailyState: 'Daily status', lastDoneDay: 'Last completed day',
    backlogDays: 'Days pending', dailyPartialLine: 'Partial; unverified facts were excluded',
    dailyExcludedLine: 'Excluded', nextStepLabel: 'Next step', outputBytesLabel: 'Output bytes',
    finishKindLabel: 'Finish reason', verdictLabel: 'Output diagnosis',
    reasoningSpace: 'Generation limit reached without body text (possibly reasoning output)',
    daysProcessed: 'Days processed', none: 'None',
    activityTitle: 'Activity', activityToday: 'Added today', activityWeek: 'Added this week',
    activityRetained: 'Retained', activityEntries: 'entries', activityDay: 'Daily', activityWeekMode: 'Weekly',
    activityTotal: 'Cumulative', activityChart: 'Activity heatmap',
    activityRule: 'Rules', activityLesson: 'Lessons',
    activityDigest: 'Summaries',
    activityHistoryNote: 'Counts use retained entries and original creation dates. Deleted archive history cannot be recovered.',
    activityDetails: 'Counting details', activityImported: 'Imported entries',
    activityUnknown: 'Invalid creation dates', activityFuture: 'Future entries excluded',
    activityBeforeWindow: 'Before this year window', adaptiveCandidates: 'Adaptive candidates',
    activityCumulativeThrough: 'Cumulative through', activityColorLabel: 'Activity colour',
    activityColorMenu: 'Colour', activityThemeColor: 'Follow theme', activityVioletColor: 'Dusk violet',
    activityHeading: 'Activity', closeColors: 'Close colours', activityLess: 'Less', activityMore: 'More', activityWindow: 'Last 365 days',
    activityBlueColor: 'Lake blue', activityTealColor: 'Teal', activityAmberColor: 'Warm gold',
    activityRoseColor: 'Dusty rose', activityCustomColor: 'Custom colour…',
    activityDayTooltip: '{date} · {count} entries', activityWeekTooltip: '{start} — {end} · {count} entries',
    activityTotalTooltip: 'Cumulative through {date} · {count} entries',
    adaptiveNoCandidates: 'No candidates', adaptiveObserving: 'Observing', adaptiveApproved: 'Active',
    adaptiveIsolated: 'Disabled', adaptiveLegacy: 'Legacy policy (evidence not inherited)',
    adaptiveTarget: 'Target version', adaptiveSource: 'Source permission', adaptiveSourceYes: 'Valid',
    adaptiveSourceNo: 'Not admitted', adaptiveSourceUnknown: 'Unknown', adaptiveReplay: 'Replay',
    adaptiveGain: 'Independent hits', adaptiveControl: 'Unrelated controls', adaptiveBlockers: 'Current blockers',
    adaptiveSuccessor: 'A newer v2 policy exists; v1 evidence is not counted.',
    adaptiveTargetCurrent: 'Current version', adaptiveTargetChanged: 'Version changed',
    adaptiveTargetRetired: 'Retired', adaptiveTargetRevision: 'Needs revision',
  }
  // Activity chart patterns are adapted from Missher-DSH-Usage-Statistics; all data stays MSE-owned.
  const ACTIVITY_COLOR_KEY = 'dsh.mse-learning.activity-color.v1'
  const ACTIVITY_MODES = ['day', 'week', 'total']
  // Keep the exact sRGB choices stored by the v1 renderer. The theme option follows DSH.
  const activityPreset = (...channels) => '#' + channels.map(n => n.toString(16).padStart(2, '0')).join('')
  const ACTIVITY_COLOR_PRESETS = [
    { id: 'themeColor', color: '', label: 'activityThemeColor' },
    { id: 'violetColor', color: activityPreset(139, 108, 207), label: 'activityVioletColor' },
    { id: 'blueColor', color: activityPreset(68, 127, 203), label: 'activityBlueColor' },
    { id: 'tealColor', color: activityPreset(54, 159, 151), label: 'activityTealColor' },
    { id: 'amberColor', color: activityPreset(198, 151, 73), label: 'activityAmberColor' },
    { id: 'roseColor', color: activityPreset(202, 117, 143), label: 'activityRoseColor' },
  ]
  function readActivityColor() {
    try {
      const value = globalThis.localStorage?.getItem(ACTIVITY_COLOR_KEY)
      return typeof value === 'string' && /^#[0-9a-f]{6}$/iu.test(value) ? value.toLowerCase() : ''
    } catch { return '' }
  }
  function writeActivityColor(value) {
    try {
      if (value === '') globalThis.localStorage?.removeItem(ACTIVITY_COLOR_KEY)
      else globalThis.localStorage?.setItem(ACTIVITY_COLOR_KEY, value)
    } catch { /* Renderer storage can be unavailable; the current choice still works in memory. */ }
  }
  function activityCounts(rows) {
    return rows.reduce((sum, row) => ({ total: sum.total + row.total,
      rule: sum.rule + row.rule, lesson: sum.lesson + row.lesson, digest: sum.digest + row.digest }),
    { total: 0, rule: 0, lesson: 0, digest: 0 })
  }
  function activityColorLevel(value, maximum) {
    return value <= 0 || maximum <= 0 ? 0 : Math.min(5, Math.max(1, Math.ceil(5 * value / maximum)))
  }
  function projectActivityWeeks(activity, mode) {
    const selectedMode = ACTIVITY_MODES.includes(mode) ? mode : 'day'
    const baseline = { total: activity.beforeWindow?.total ?? 0,
      rule: activity.beforeWindow?.rule ?? 0, lesson: activity.beforeWindow?.lesson ?? 0,
      digest: activity.beforeWindow?.digest ?? 0 }
    let running = { ...baseline }
    const periods = activity.weeks.map(week => {
      const visibleDays = week.days.filter(Boolean)
      const visibleCounts = activityCounts(visibleDays)
      const weekSummary = activity.weekSummaries?.find(row => row.start === week.start)
      const counts = weekSummary === undefined ? visibleCounts : {
        total: weekSummary.total, rule: weekSummary.rule, lesson: weekSummary.lesson, digest: weekSummary.digest,
      }
      running = { total: running.total + visibleCounts.total, rule: running.rule + visibleCounts.rule,
        lesson: running.lesson + visibleCounts.lesson, digest: running.digest + visibleCounts.digest }
      const end = new Date(`${week.start}T00:00:00.000Z`)
      end.setUTCDate(end.getUTCDate() + 6)
      return { start: week.start, end: weekSummary?.end ?? end.toISOString().slice(0, 10),
        actualEnd: visibleDays.at(-1)?.date ?? null, sourceDays: week.days, visibleCounts, counts,
        cumulativeCounts: { ...running } }
    })
    const maximum = selectedMode === 'day'
      ? Math.max(0, ...periods.flatMap(period => period.sourceDays.filter(Boolean).map(day => day.total)))
      : selectedMode === 'week'
        ? Math.max(0, ...periods.map(period => period.counts.total))
        : Math.max(baseline.total, ...periods.map(period => period.cumulativeCounts.total))
    return periods.map(period => {
      const displayTotal = selectedMode === 'day' ? null
        : selectedMode === 'week' ? period.counts.total : period.cumulativeCounts.total
      const level = selectedMode === 'day' ? null : activityColorLevel(displayTotal, maximum)
      const filledRows = selectedMode === 'week'
        ? (displayTotal <= 0 || maximum <= 0 ? 0
          : Math.min(7, Math.max(1, Math.ceil(Math.log1p(displayTotal) / Math.log1p(maximum) * 7))))
        : selectedMode === 'total'
          ? (displayTotal <= 0 || maximum <= 0 ? 0
            : Math.min(7, Math.max(1, Math.ceil(displayTotal / maximum * 7)))) : 7
      const visibleRows = period.sourceDays.flatMap((day, row) => day === null ? [] : [row])
      const visibleRank = new Map(visibleRows.map((row, index) => [row, index]))
      const visibleFillCount = Math.min(filledRows, visibleRows.length)
      return { ...period, days: period.sourceDays.map((day, row) => {
        if (day === null) return null
        const dayLevel = selectedMode === 'day' ? activityColorLevel(day.total, maximum)
          : visibleRank.get(row) >= visibleRows.length - visibleFillCount ? level : 0
        return { ...day, displayTotal: selectedMode === 'day' ? day.total : displayTotal,
          level: dayLevel, periodStart: selectedMode === 'day' ? day.date : period.start,
          periodEnd: selectedMode === 'day' ? day.date
            : selectedMode === 'week' ? period.end : period.actualEnd ?? day.date }
      }) }
    })
  }
  function activityTooltipText(dict, mode, day) {
    const template = mode === 'day' ? dict.activityDayTooltip
      : mode === 'week' ? dict.activityWeekTooltip : dict.activityTotalTooltip
    const values = { date: day.periodEnd, start: day.periodStart, end: day.periodEnd,
      count: String(day.displayTotal) }
    return template.replace(/\{(date|start|end|count)\}/gu, (_, key) => values[key])
  }
  function ActivityColors({ color, onChange, dict }) {
    const [open, setOpen] = React.useState(false)
    const palette = React.useRef(null)
    const trigger = React.useRef(null)
    const input = React.useRef(null)
    const restoreFocus = React.useRef(false)
    const close = () => {
      restoreFocus.current = true
      setOpen(false)
    }
    React.useEffect(() => {
      if (!open) {
        if (restoreFocus.current) trigger.current?.focus({ preventScroll: true })
        restoreFocus.current = false
        return
      }
      palette.current?.querySelector('[aria-checked=true]')?.focus({ preventScroll: true })
      const outside = event => {
        if (!palette.current?.contains(event.target)) setOpen(false)
      }
      const escape = event => {
        if (event.key !== 'Escape' || event.isComposing) return
        event.preventDefault()
        event.stopPropagation()
        close()
      }
      window.addEventListener('keydown', escape, true)
      window.addEventListener('click', outside, true)
      window.addEventListener('focusin', outside, true)
      return () => {
        window.removeEventListener('keydown', escape, true)
        window.removeEventListener('click', outside, true)
        window.removeEventListener('focusin', outside, true)
      }
    }, [open])
    const selected = ACTIVITY_COLOR_PRESETS.find(preset => preset.color === color)
    const items = [...ACTIVITY_COLOR_PRESETS, { id: 'customColor', label: 'activityCustomColor', color }]
    const commit = value => {
      onChange(value)
      close()
    }
    const radios = items.map(({ id, label, color: swatch }, i) => {
      const custom = id === 'customColor'
      const active = (selected?.id ?? 'customColor') === id
      return h('button', { key: id, type: 'button', role: 'radio', 'aria-checked': active,
        'data-color': id, 'aria-label': dict[label], title: dict[label], tabIndex: active ? 0 : -1,
        onClick: () => custom ? input.current?.click() : commit(swatch),
        onKeyDown: event => navigateChoice(event, i, items.length, n => {
          // Keep the strip open for successive arrow presses. Enter/Space commits.
          if (n < items.length - 1) onChange(items[n].color)
        }) }, custom && !active ? '+' : h('span', { style: {
          background: swatch || 'var(--dsw-alias-brand-primary)' } }))
    })
    return h('div', { className: 'mse-palette', ref: palette, 'data-open': open }, [
      h('button', { key: 'trigger', ref: trigger, className: 'mse-palette-trigger', type: 'button',
        hidden: open, 'aria-expanded': open, 'aria-label': dict.activityColorLabel, onClick: () => setOpen(true) }, [
        h('span', { key: 'bars', className: 'mse-palette-bars', 'aria-hidden': true,
          style: { color: color || 'var(--dsw-alias-brand-primary)' } },
          [0.28, 0.62, 1].map(opacity => h('i', { key: opacity, style: { opacity } }))),
        dict.activityColorMenu,
      ]),
      h('div', { key: 'tray', className: 'mse-swatches', hidden: !open }, [
        h('div', { key: 'colors', role: 'radiogroup', 'aria-label': dict.activityColorLabel }, radios),
        h('button', { key: 'close', type: 'button', 'aria-label': dict.closeColors, onClick: close }, '×'),
      ]),
      h('input', { key: 'custom', ref: input, className: 'mse-activity-color-input',
        type: 'color', tabIndex: -1, 'aria-label': dict.activityCustomColor,
        value: color || ACTIVITY_COLOR_PRESETS[1].color,
        onChange: event => commit(event.currentTarget.value.toLowerCase()) }),
    ])
  }

  const TYPE_ZH = { rule: zh.typeRule, lesson: zh.typeLesson, digest: zh.typeDigest }
  const TYPE_EN = { rule: en.typeRule, lesson: en.typeLesson, digest: en.typeDigest }
  const STATUS_ZH = { user_rule: zh.statusActive, pending: '待验证', check_passed: zh.statusActive,
    needs_revision: '需修订', superseded: zh.statusSuperseded }
  const STATUS_EN = { user_rule: en.statusActive, pending: 'Pending review', check_passed: en.statusActive,
    needs_revision: 'Needs revision', superseded: en.statusSuperseded }
  const STORAGE_REASON_ZH = { invalid_memory: zh.storageInvalidMemory,
    invalid_store: zh.storageInvalidStore, state_unavailable: zh.storageUnavailable,
    invalid_state_root: zh.storageUnavailable, capacity: zh.storageCapacity,
    entry_capacity: zh.storageCapacity, durability_unconfirmed: zh.storageDurability,
    lock_busy: zh.storageBusy, ENOSPC: zh.storageCapacity, EIO: zh.storageUnavailable,
    EACCES: zh.storageUnavailable, EROFS: zh.storageUnavailable,
    transaction_async: zh.storageUnavailable, transaction_reentry: zh.storageUnavailable }
  // EVOLUTION016: fixed revision-reason vocabulary for the EXISTING entry detail rows.
  const REVISION_REASON_ZH = { matched_recurrence: '同类任务再次失败', matched_recurrence_late: '旧版晚到同类失败',
    check_failed: '检查未通过', check_failed_late: '旧版晚到检查未通过', check_passed: '检查通过',
    check_passed_late: '旧版晚到检查通过', legacy_superseded_partial: '升级前旧快照（部分资料）',
    user_correction: '用户纠正', retired: '停用' }
  const revisionReasonText = reason => REVISION_REASON_ZH[reason] ?? String(reason ?? '—')
  const REASON_ZH = { no_correction: '不是可复用纠正', one_off: '一次性调整，不升级为长期规则',
    uncertain: '不确定，不强行升级', generic_advice: '通用空话被拒绝',
    negation_or_scope_dropped: '否定或项目条件被改写，已拒绝', evidence_not_verbatim: '证据非原话，已拒绝',
    invalid_result: '输出不符合契约，已拒绝', duplicate: '重复，未再存',
    unknown_cost: '未知费用，已保留记录且不自动重发', extract_invalid: '输出不符合契约，已拒绝',
    session_unattributed: '会话未登记到注册工作区，未采集',
    registry_unavailable: '工作区注册表暂不可用，未采集',
    turn_material_outside: '本轮材料引用外部文件，未采集',
    material_outside_reference: '材料引用外部文件，未入队',
    tool_material_outside: '工具材料涉及外部路径，未采集',
    tool_output_outside: '失败输出涉及外部路径，未采集',
    source_unverified: '旧材料来源未能确认，不再发送',
    material_unverified: '旧材料涉及外部文件，不再发送',
    immediate_rule_rejected: '不符合即时入库的既有校验（过长/含敏感形态），未即时保存',
    candidate_rejected: '纠正审计写入被既有字段边界拒绝（已按 UTF-16 单位裁剪；仍未入库）',
    store_unavailable: '学习库暂时不可读写（已跳过本次审计写入，不影响当前步骤）',
    entry_capacity: '学习库条目已满，新条目已等待或拒收，现有条目保留',
    recall_strategy_capacity: '当前或验证中的召回策略已占满名额，现有召回仍可用',
    turn_facts_rejected: '回合事实写入被既有字段边界拒绝，不影响当前回合',
    temp_workspace_excluded: '临时工作区未采集',
    user_correction: '用户纠正停用',
    temporary_scope: '临时限定，不长期保存', model_uncertain: '长期性不确定，未保存',
    scope_uncertain: '范围不明，未保存', anchor_not_current: '当前原话锚点缺失，已拒绝',
    reference_not_found: '引用的前文不存在，已拒绝', reference_not_actual: '当前并未真正指代前文，已拒绝',
    reference_not_related: '引用的前文与当前对象无关，已拒绝',
    reference_not_provided: '当前指代前文但未提供有效引用，已拒绝',
    quoted_context_not_authority: '引用/日志前文不是授权，已拒绝',
    context_material_outside: '上下文引用外部文件，整条省略',
    context_too_long: '上下文单条过长，整条省略',
    context_total_exceeded: '上下文合计超限，整条省略',
    context_overflow: '上下文条数超限，整条省略',
    context_invalid: '上下文来源不明，整条省略',
    context_no_turn_boundary: '上下文缺少真实回合边界，整条省略',
    context_current_turn: '上下文属于当前回合，未作为前文' }
  // Readable basis vocabulary for the existing corrections status line. Unknown text (including
  // any model-provided basis) stays verbatim, bounded elsewhere by statusView.
  const BASIS_ZH = { current_message: '当前消息', scope_conservative_project: '范围保守按项目',
    legacy_intent: '旧意图格式', model_one_off: '模型判一次性', model_uncertain: '模型长期性不明',
    legacy_uncertain: '旧格式不确定', temporary_sentence: '临时句', structured_work_order: '单次工单',
    invalid_row: '异常模型行',
    project_without_attributed_cwd: '项目归属不明', scope_uncertain_no_project: '范围不明且无项目',
    invalid_rows: '异常模型行' }
  const basisTextOf = basis => String(basis ?? '').split(';').filter(Boolean).map(part => {
    const turn = part.match(/^context_turn_(.+)$/u)
    return turn === null ? (BASIS_ZH[part] ?? part) : `引用第${turn[1]}轮`
  }).join('；')
  const contextOmittedTextOf = value => String(value ?? '').split(',').filter(Boolean)
    .map(code => REASON_ZH[code] ?? code).join('；')
  const WAIT_ZH = { paused: '已暂停', in_flight: '已有一次后台复盘在进行', busy: '前台任务进行中，稍后再试',
    done_today: '今天已总结', no_activity: '空白日已跳过', no_route: '还没有可用的模型路由',
    digest_sources_unverified: '当日事实来源无法核验，已安全跳过',
    retry_low_yield: '同一路线两次精简重试仍被截断，暂缓自动重试',
    material_exhausted: '已用完自动尝试次数，等待新证据或人工复核',
    digest_facts_filtered: '部分事实来源未核验，已安全跳过',
    source_unproven: '证据没有可证来源，安全等待',
    digest_ledger_full: '日账身份容量已满，诚实等待',
    reflection_truncation_exhausted: '输出截断且唯一重试已用尽，需新证据或人工审计',
    reflection_compaction_exhausted: '字段超限且唯一压缩重试已用尽，需新证据或人工审计',
    no_source_route: '来源会话没有可用路线', same_material_needs_audited_retry: '同一材料需人工审计重试',
    unknown_cost_never_auto_replayed: '一次未知费用的调用已保留记录，不会自动重发',
    background_error_invalid_memory: '后台记录未通过校验，请查看诊断记录',
    entry_capacity: '学习库条目已满，新经验暂缓保存',
    background_error_unexpected: '后台学习暂时异常，请查看诊断记录', null: '—' }
  // MSE21: a REAL next step for a settled task (never a fake dash / generic failure).
  const NEXT_ZH = { retry_low_yield: WAIT_ZH.retry_low_yield, retry_paused: '已暂停自动重试', in_flight: '调用中', retry_pending: '已知费用，待唯一重试',
    exhausted_needs_evidence: '已用尽，需新证据或人工审计', unknown_cost_hold: '未知费用持有，不会自动重放' }
  const WAIT_EN = { paused: 'Paused', in_flight: 'Another background task is running', busy: 'Foreground work is active',
    done_today: 'Summary already completed today', no_activity: 'Empty day skipped', no_route: 'No model route available',
    digest_sources_unverified: 'Daily sources could not be verified; skipped safely',
    retry_low_yield: 'Two short retries were cut off on this route. Automatic retries are on hold.',
    material_exhausted: 'Automatic attempts exhausted. Waiting for new evidence or review.',
    digest_facts_filtered: 'Some unverified facts were excluded', source_unproven: 'Waiting for attributable evidence',
    digest_ledger_full: 'Daily ledger is full', reflection_truncation_exhausted: 'Output remained truncated; new evidence or review is needed',
    reflection_compaction_exhausted: 'Output could not fit; new evidence or review is needed',
    no_source_route: 'No route for the source session', same_material_needs_audited_retry: 'This material needs a manual audited retry',
    unknown_cost_never_auto_replayed: 'Unknown-cost call held; it will not be replayed',
    background_error_invalid_memory: 'Background result failed validation; check diagnostics', entry_capacity: 'Memory is full; new lessons are on hold',
    background_error_unexpected: 'Background learning failed; check diagnostics', null: '—' }
  const NEXT_EN = { retry_low_yield: WAIT_EN.retry_low_yield, retry_paused: 'Automatic retries paused', in_flight: 'Running', retry_pending: 'One known-cost retry pending',
    exhausted_needs_evidence: 'No retries remain; new evidence or review is needed',
    unknown_cost_hold: 'Unknown-cost call held; no replay' }
  const OUTCOME_ZH = { completed: zh.outcomeCompleted, aborted: zh.outcomeAborted,
    verified: zh.outcomeVerified, failed: zh.outcomeFailed, cancelled: zh.outcomeCancelled,
    unknown: zh.outcomeUnknown }
  const RSI_STAGE_ZH = { admission: zh.rsiStageAdmission, probe: zh.rsiStageProbe,
    tool_result: zh.rsiStageToolResult, pending: zh.rsiStagePending, settled: zh.rsiStageSettled }
  const RSI_RESULT_ZH = { created: zh.rsiResultCreated, holdout_hit: zh.rsiResultHoldout,
    holdout_miss: zh.rsiResultMiss,
    negative_control: zh.rsiResultControl, approved: zh.rsiResultApproved,
    rejected: zh.rsiResultRejected, isolated: zh.rsiResultIsolated,
    unknown: zh.rsiResultUnknown, feature_refused: zh.rsiResultFeatureRefused }
  const RSI_REASON_ZH = { probe_created: zh.rsiReasonProbeCreated,
    failure_admitted: zh.rsiReasonFailureAdmitted, failure_duplicate: zh.rsiReasonFailureDuplicate,
    failure_rejected: zh.rsiReasonFailureRejected, source_refused: zh.rsiReasonSourceRefused,
    material_refused: zh.rsiReasonMaterialRefused, output_incomplete: zh.rsiReasonOutputIncomplete,
    cancelled: zh.rsiReasonCancelled, no_failure: zh.rsiReasonNoFailure,
    pending_signal: zh.rsiReasonPendingSignal, no_pending_signal: zh.rsiReasonNoPendingSignal,
    storage_unavailable: zh.rsiReasonStorageUnavailable, no_adaptive_decision: zh.rsiReasonNoDecision,
    unknown_outcome: zh.rsiReasonUnknownOutcome,
    unique_native_method_match: zh.rsiReasonUniqueNative,
    independent_same_objective: zh.rsiReasonIndependentSame,
    same_session_or_query: zh.rsiReasonSameSession, competing_method_failure: zh.rsiReasonCompeting,
    same_signature_recurrence: zh.rsiReasonRecurrence, native_checker_failure: zh.rsiReasonCheckerFailure,
    cancelled_or_unknown: zh.rsiReasonCancelledUnknown, source_revoked: zh.rsiReasonSourceRevoked,
    material_revoked: zh.rsiReasonMaterialRevoked, policy_stale: zh.rsiReasonPolicyStale,
    insufficient_safe_features: zh.rsiReasonInsufficientFeatures, already_tracked: zh.rsiReasonAlreadyTracked,
    candidate_not_additive: zh.rsiReasonNotAdditive,
    ambiguous_native_failure: zh.rsiReasonAmbiguousFailure,
    baseline_explains_failure: zh.rsiReasonBaselineExplains, stale_probe: zh.rsiReasonStaleProbe,
    probe_capacity: zh.rsiReasonProbeCapacity,
    independent_unmatched_objective: zh.rsiReasonUnmatchedObjective,
    condition_missed_same_objective: '条件未命中同一目标',
    incomparable_evidence: '候选历史不一致', round_not_selected: '本轮选择了其他候选',
    awaiting_negative_control: zh.rsiReasonAwaitingControl, strategy_disabled: zh.rsiReasonStrategyDisabled,
    revision_limit: zh.rsiReasonRevisionLimit, same_mechanism_rejected: zh.rsiReasonSameMechanism,
    active_policy_capacity: zh.rsiReasonPolicyCapacity,
    counterexample_child: zh.rsiReasonCounterexampleChild }
  const RSI_REASON_EN = { probe_created: 'Real probe recorded', failure_admitted: 'Failure evidence accepted',
    failure_duplicate: 'Duplicate failure evidence', failure_rejected: 'Failure evidence rejected',
    source_refused: 'Source no longer admitted', material_refused: 'Material rejected',
    output_incomplete: 'Tool output incomplete', cancelled: 'Tool call cancelled', no_failure: 'No tool failure',
    pending_signal: 'Awaiting settlement', no_pending_signal: 'No pending signal', storage_unavailable: 'Memory unavailable',
    no_adaptive_decision: 'No adaptive decision', unknown_outcome: 'Outcome unknown',
    unique_native_method_match: 'Unique native failure match', independent_same_objective: 'Independent same-objective hit',
    condition_missed_same_objective: 'Same objective missed by this condition',
    incomparable_evidence: 'Candidate histories differ', round_not_selected: 'Another candidate won this round',
    same_session_or_query: 'Repeated session or query', competing_method_failure: 'Another method explains the failure',
    same_signature_recurrence: 'Same failure recurred', native_checker_failure: 'Native check failed',
    cancelled_or_unknown: 'Cancelled or unknown result', source_revoked: 'Source permission revoked',
    material_revoked: 'Material permission revoked', policy_stale: 'Policy version is stale',
    insufficient_safe_features: 'Insufficient safe features', already_tracked: 'Policy already tracked',
    candidate_not_additive: 'No added value', ambiguous_native_failure: 'Failure target is ambiguous',
    baseline_explains_failure: 'Baseline explains failure', stale_probe: 'Probe expired',
    probe_capacity: 'Probe capacity reached', independent_unmatched_objective: 'Objective did not match',
    awaiting_negative_control: 'Awaiting negative control', strategy_disabled: 'Strategy disabled',
    revision_limit: 'Revision limit reached', same_mechanism_rejected: 'Repeated revision mechanism',
    active_policy_capacity: 'Current or in-validation policies occupy all slots',
    counterexample_child: 'Counterexample revision created' }
  // Chinese reads first; the original code stays in parentheses for tracing.
  const TERMINAL_ZH = { saved: '已保存', committed: '已入库', linked: '已关联', skipped: '已跳过',
    entry_capacity: '经验容量已满，新条目未保存',
    truncated: '输出截断', output_too_large: '输出过长', attempt_aborted: '尝试中止',
    invalid_result: '输出不符合契约', model_unparseable: '输出无法解析', connection_reset: '连接中断',
    timeout: '超时', paused: '已暂停', aborted: '已中止', audit_retry_accepted: '审计重试已受理',
    same_material_needs_audited_retry: '同一材料需人工审计重试', unknown_cost: '未知费用，已保留',
    invalid_lesson: '经验不符合契约', needs_compaction: '文本超限', not_grounded_evidence: '内容与证据脱节',
    problem_not_reflectable: '问题不可反思', revision_already_attempted: '该证据已尝试过',
    reflection_interrupted: '反思被中断', attempt_in_flight: '已有尝试在途',
    not_reviseable: '不可修订', no_digest: '当日无内容', failed: '失败',
    model_failed: '模型调用失败' }
  const terminalZh = code => code === null || code === undefined ? null
    : TERMINAL_ZH[code] ? `${TERMINAL_ZH[code]}（${code}）` : code
  const TERMINAL_EN = { saved: 'Saved', committed: 'Committed', linked: 'Linked', skipped: 'Skipped',
    entry_capacity: 'Entry capacity reached; not saved', truncated: 'Output truncated',
    output_too_large: 'Output too large', attempt_aborted: 'Attempt aborted', invalid_result: 'Invalid output',
    model_unparseable: 'Output could not be parsed', connection_reset: 'Connection reset', timeout: 'Timed out',
    paused: 'Paused', aborted: 'Aborted', audit_retry_accepted: 'Audited retry accepted',
    same_material_needs_audited_retry: 'Manual audited retry required', unknown_cost: 'Unknown cost; held',
    invalid_lesson: 'Lesson failed validation', needs_compaction: 'Text exceeded limit',
    not_grounded_evidence: 'Output was not grounded in evidence', problem_not_reflectable: 'Problem cannot be reflected',
    revision_already_attempted: 'Evidence already tried', reflection_interrupted: 'Reflection interrupted',
    attempt_in_flight: 'Attempt already in flight', not_reviseable: 'Cannot revise', no_digest: 'No daily activity',
    failed: 'Failed', model_failed: 'Model call failed' }
  // Success/normal endings NEVER get a retry button; unknown cost never gets one either.
  const OK_TERMINALS = new Set(['saved', 'committed', 'linked', 'skipped', 'audit_retry_accepted'])
  const summaryText = (text, max = 96) => {
    const one = String(text ?? '').replace(/\s+/gu, ' ').trim()
    return one.length <= max ? one : `${one.slice(0, max)}…`
  }
  const atText = at => Number.isFinite(at) ? new Date(at).toLocaleString('zh-CN', { hour12: false }) : '—'

  const STYLE = `
.mse-details{
 --sz-16:16px;--sz-24:24px;--sz-32:32px;--sz-40:40px;
 --sp-0:0px;--sp-4:4px;--sp-8:8px;--sp-12:12px;--sp-16:16px;--sp-24:24px;--sp-32:32px;
 --r-group:16px;--r-group-row:max(0px,calc(var(--r-group) - var(--sp-4)));
 --r-seg:16px;--r-seg-inner:max(0px,calc(var(--r-seg) - var(--sp-4)));
 --r-pill:999px;--r-tile:2px;
 --thumb-hairline:color-mix(in srgb,var(--dsw-alias-label-primary) 4.5%,transparent);
 --r-ctl:8px;--r-ctl-inner:max(0px,calc(var(--r-ctl) - var(--sp-4)));
 --ico-first-label:calc((24px - var(--sz-16)) / 2);
 --ink:var(--dsw-alias-label-primary);--secondary:var(--dsw-alias-label-secondary);--hint:var(--dsw-alias-label-tertiary);
 --line:var(--dsw-alias-border-l1);--panel:var(--dsw-alias-bg-layer-1);--base:var(--dsw-alias-bg-module-platform);
 --hover:var(--dsw-alias-interactive-bg-hover);--focus:var(--dsw-alias-link);
 color:var(--ink);font:inherit;font-size:14px;line-height:24px;min-width:0;width:100%;container-type:inline-size;overflow-wrap:anywhere
}
[data-ds-dark-theme] .mse-details{--thumb-hairline:color-mix(in srgb,var(--ink) 8%,transparent)}
.mse-details *{box-sizing:border-box;min-width:0}
.mse-details p,.mse-details h1,.mse-details h2,.mse-details dl,.mse-details dd{margin:0}
.mse-details button,.mse-details input{font:inherit;color:inherit}
.mse-details button{border:0;background:transparent;cursor:pointer;padding:0;font-size:13px;line-height:20px}
.mse-details button:disabled{cursor:default;opacity:.45}
.mse-details button:focus-visible,.mse-details .mse-pane:focus-visible{outline:2px solid var(--focus);outline-offset:-2px}
.mse-details [hidden]{display:none!important}
.mse-details h1{font-size:20px;line-height:32px;font-weight:600;letter-spacing:-.02em}
.mse-details .mse-heading,.mse-details .mse-heading-title,.mse-details .mse-inline,.mse-details .mse-statline,.mse-details .mse-status,.mse-details .mse-section-title,.mse-details .mse-activity-header{display:flex;align-items:center;flex-wrap:wrap;gap:var(--sp-8)}
.mse-details .mse-heading,.mse-details .mse-section-title{justify-content:space-between}
.mse-details .mse-heading-title{gap:var(--sp-12)}
.mse-details .mse-status{font-size:12px;line-height:16px;height:var(--sz-24);corner-shape:round;border-radius:var(--r-pill);padding:0 var(--sp-8);background:var(--base);color:var(--secondary)}
.mse-details .mse-toolbar,.mse-details .mse-heading,.mse-details .mse-subpage>h1{margin-bottom:var(--sp-16)}
.mse-details .mse-heading-action,.mse-details .mse-pause,.mse-details .mse-inline button,.mse-details .mse-section-title button,.mse-details .mse-actions button,.mse-details .mse-settings-actions button,.mse-details .mse-overview-actions button{height:var(--sz-32);padding:0 var(--sp-12);border-radius:var(--r-ctl);font:inherit;font-weight:400;font-size:13px;line-height:20px}
.mse-details .mse-settings-actions button:last-child,.mse-details .mse-overview-actions button:last-child{background:var(--dsw-alias-brand-primary);color:var(--dsw-alias-label-primary-foreground)}
.mse-details .mse-overview-actions,.mse-details .mse-settings-actions{display:flex;align-items:center;justify-content:flex-end;gap:var(--sp-8);flex-wrap:wrap;margin-top:var(--sp-16);padding-top:var(--sp-16);border-top:1px solid var(--line)}
.mse-details .mse-overview-actions .mse-unit{margin-right:auto}
.mse-details .mse-section-title{margin:var(--sp-24) 0 var(--sp-8);font-size:13px;font-weight:600;line-height:20px;color:var(--secondary)}
.mse-details .mse-section-title:first-child{margin-top:0}
.mse-details .mse-count,.mse-details .mse-library-size,.mse-details .mse-unit,.mse-details .mse-hint,.mse-details .mse-empty,.mse-details .mse-meta,.mse-details .mse-activity-history,.mse-details .mse-panel-message{color:var(--hint);font-weight:400;font-size:12px;line-height:16px}
.mse-details .mse-count{font-variant-numeric:tabular-nums}
.mse-details .mse-panel-message,.mse-details .mse-empty,.mse-details .mse-statline{padding:var(--sp-12) 0}
.mse-details .mse-detail-text{white-space:pre-wrap;margin-bottom:var(--sp-12)}
.mse-details .mse-error,.mse-details .mse-status[data-unavailable=true]{color:var(--dsw-alias-state-error-primary)}
.mse-details .mse-hint{margin-top:var(--sp-4)}
.mse-details .mse-control-list{border:1px solid var(--line);padding:var(--sp-4);border-radius:var(--r-group);background:color-mix(in srgb,var(--base) 45%,var(--panel))}
.mse-details .mse-row,.mse-details .mse-drill{display:flex;align-items:center;gap:var(--sp-16);padding:var(--sp-12) 0;width:100%;position:relative;text-align:start}
.mse-details .mse-control-list>:is(.mse-row,.mse-drill){border-radius:var(--r-group-row);padding:var(--sp-8) var(--sp-12);min-height:48px}
.mse-details .mse-control-list>*+*::before{content:"";position:absolute;inset-inline:12px;top:0;height:1px;background:var(--line)}
.mse-details .mse-row-main,.mse-details .mse-summary{flex:1;min-width:0}
.mse-details .mse-row-title,.mse-details .mse-summary{font-size:14px;line-height:24px;font-weight:500;overflow-wrap:anywhere}
.mse-details .mse-row-side{display:flex;align-items:center;justify-content:flex-end;max-width:55%;gap:var(--sp-8);font-size:13px;line-height:20px}
.mse-details .mse-row-top{align-items:flex-start}
.mse-details .mse-row-stacked{display:block}
.mse-details .mse-row-stacked .mse-row-side{max-width:100%;justify-content:flex-start;flex-wrap:wrap}
.mse-details .mse-drill{align-items:flex-start;gap:var(--sp-8);font-size:14px;line-height:24px}
.mse-details .mse-drill:hover,.mse-details .mse-back:hover,.mse-details .mse-chips button:hover{background:var(--hover)}
.mse-details .mse-chevron{flex:none;width:var(--sz-16);height:var(--sz-16);margin-top:var(--ico-first-label);color:var(--hint)}
.mse-details .mse-meta{display:flex;gap:var(--sp-4) var(--sp-8);flex-wrap:wrap;align-items:center;min-height:24px}
.mse-details .mse-drill>.mse-meta{max-width:50%;justify-content:flex-end;text-align:right}
.mse-details .mse-summary-stack{display:flex;flex-direction:column;gap:var(--sp-4)}
.mse-details .mse-summary-stack .mse-meta{min-height:16px}
.mse-details .mse-back{display:inline-flex;align-items:center;gap:var(--sp-4);height:var(--sz-32);padding:0 var(--sp-8) 0 0;color:var(--secondary);border-radius:var(--r-ctl);margin-bottom:var(--sp-8)}
.mse-details .mse-back svg{width:var(--sz-16);height:var(--sz-16);transform:rotate(180deg)}
.mse-details .mse-pane>:is(.mse-drill,.mse-row),.mse-details .mse-subpage>:is(.mse-drill,.mse-row),.mse-details [data-mse-improvement]>.mse-drill{border-bottom:1px solid var(--line)}
.mse-details .mse-definition{display:grid;grid-template-columns:fit-content(40%) minmax(0,1fr);gap:var(--sp-12) var(--sp-16);font-size:13px;line-height:20px;margin:var(--sp-16) 0}
.mse-details .mse-definition dt{color:var(--secondary)}
.mse-details .mse-definition dd{text-align:end;font-variant-numeric:tabular-nums}
.mse-details .mse-definition.mse-left dd{text-align:start;white-space:pre-wrap}
.mse-details .mse-settings [role=switch]{position:relative;flex:none;width:var(--sz-40);height:var(--sz-24);corner-shape:round;border-radius:var(--r-seg-inner);border:0;background:var(--dsw-alias-border-l3)}
.mse-details .mse-settings [role=switch]>*{display:none}
.mse-details .mse-settings [role=switch]::after{content:"";position:absolute;inset:var(--sp-4) auto auto var(--sp-4);width:var(--sz-16);height:var(--sz-16);corner-shape:round;border-radius:max(0px,calc(var(--r-seg-inner) - var(--sp-4)));background:var(--panel)}
.mse-details .mse-settings [role=switch][aria-checked=true]{background:var(--dsw-alias-brand-primary)}
.mse-details .mse-settings [role=switch][aria-checked=true]::after{transform:translateX(var(--sz-16))}
.mse-details .mse-settings-value-row .mse-row-side,.mse-details .mse-settings.mse-control-list .mse-row-side{width:168px}
.mse-details .mse-stepper,.mse-details .mse-setting-text{width:100%;height:var(--sz-32);border-radius:var(--r-ctl);background:var(--base);outline:1px solid var(--line);outline-offset:-1px;border:0;padding:var(--sp-4);display:flex;align-items:center}
.mse-details .mse-stepper{display:inline-grid;grid-template-columns:var(--sz-24) minmax(72px,1fr) var(--sz-24);gap:var(--sp-4)}
.mse-details .mse-stepper button{width:var(--sz-24);height:var(--sz-24);border-radius:var(--r-ctl-inner);display:grid;place-items:center}
.mse-details .mse-stepper button:hover:not(:disabled){background:var(--panel)}
.mse-details .mse-mid{display:flex;align-items:center;justify-content:center;gap:var(--sp-4)}
.mse-details .mse-mid .mse-setting-number{width:auto;padding:0;border:none;background:transparent;height:var(--sz-24)}
/* Match native input ink to the smaller suffix, including its leading side bearing.
   Keep the edit line, selection and caret together. Layout stays symmetric. */
.mse-details .mse-mid .mse-unit{white-space:nowrap;transform:translate(-.5px,.5px)}
.mse-details .mse-mid input,.mse-details .mse-setting-text input{appearance:textfield;background:transparent;text-align:center;font:inherit;font-size:13px;line-height:20px;height:var(--sz-24);font-variant-numeric:tabular-nums;border:none;padding:0;transform:translateY(-.5px)}
.mse-details .mse-mid input{width:auto;field-sizing:content;min-width:1ch;max-width:100%}
.mse-details .mse-mid input::-webkit-inner-spin-button,.mse-details .mse-mid input::-webkit-outer-spin-button{-webkit-appearance:none;margin:0}
.mse-details .mse-stepper:focus-within,.mse-details .mse-setting-text:focus-within{outline:2px solid var(--focus)}
.mse-details .mse-setting-text:has([aria-invalid=true]),.mse-details .mse-stepper:has([aria-invalid=true]){outline:1px solid var(--dsw-alias-state-error-primary)}
.mse-details .mse-seg,.mse-details .mse-swatches{display:inline-flex;align-items:center;gap:var(--sp-4);height:var(--sz-32);padding:var(--sp-4);max-width:100%;corner-shape:round;border-radius:var(--r-seg);background:var(--base);vertical-align:top}
.mse-details .mse-seg button,.mse-details .mse-swatches button{display:inline-flex;align-items:center;justify-content:center;gap:var(--sp-4);border:1px solid transparent;corner-shape:round;border-radius:var(--r-seg-inner);height:var(--sz-24);padding:0 var(--sp-12);white-space:nowrap;color:var(--secondary)}
.mse-details .mse-seg button:hover,.mse-details .mse-swatches button:hover{color:var(--ink)}
.mse-details .mse-seg button:is([aria-checked=true],[aria-selected=true]),.mse-details .mse-swatches button[aria-checked=true]{color:var(--ink);font-weight:500;background:var(--panel);border-color:var(--thumb-hairline)}
.mse-details .mse-row-side .mse-seg{width:100%}
.mse-details .mse-row-side .mse-seg button{flex:auto;padding:0 var(--sp-4)}
.mse-details [data-mse-improvement] .mse-row-side{width:max-content;max-width:55%}
.mse-details .mse-filters,.mse-details .mse-chips{display:flex;gap:var(--sp-8);flex-wrap:wrap;align-items:center}
.mse-details .mse-filters{display:grid;margin-bottom:var(--sp-8)}
.mse-details .mse-chips button{height:var(--sz-32);padding:0 var(--sp-12);corner-shape:round;border-radius:var(--r-pill);color:var(--secondary)}
.mse-details .mse-chips button[aria-checked=true]{background:var(--base);color:var(--ink);font-weight:500}
.mse-details .mse-chip-label{font-size:12px;line-height:16px;color:var(--hint);min-width:var(--sz-32)}
.mse-details .mse-metrics,.mse-details .mse-activity-summary{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,112px),1fr));gap:var(--sp-16);margin:0 0 var(--sp-16);padding-bottom:var(--sp-16);border-bottom:1px solid var(--line)}
.mse-details .mse-metrics-2{grid-template-columns:minmax(max-content,1fr) minmax(0,1fr)}
.mse-details .stat-item,.mse-details .mse-activity-metric{display:flex;flex-direction:column-reverse;justify-content:flex-end;gap:var(--sp-4)}
.mse-details .stat-item+.stat-item,.mse-details .mse-activity-metric+.mse-activity-metric{border-left:1px solid var(--line);padding-left:var(--sp-16)}
.mse-details .mse-metric-label,.mse-details .mse-activity-metric dt{color:var(--hint);font-size:12px;line-height:16px}
.mse-details .mse-metric-value b,.mse-details .mse-activity-metric dd{display:block;width:fit-content;max-width:100%;white-space:nowrap;font-size:24px;line-height:32px;font-weight:600;letter-spacing:-.02em;font-variant-numeric:tabular-nums}
.mse-details .mse-learning-overview,.mse-details [data-mse-improvement]{margin-bottom:var(--sp-24)}
.mse-details .mse-activity-header{flex-wrap:nowrap;height:var(--sz-32);margin-bottom:var(--sp-12)}
.mse-details .mse-activity-header h2,.mse-details .mse-learning-overview .mse-section-title{font-size:14px;font-weight:600;line-height:24px;color:var(--ink)}
.mse-details .mse-activity-header h2{white-space:nowrap}
.mse-details .mse-activity-tabs{margin-inline-start:auto}
.mse-details .mse-palette,.mse-details .mse-swatches [role=radiogroup]{position:relative;display:inline-flex;align-items:center;gap:var(--sp-4);flex:none}
.mse-details .mse-palette-trigger{height:var(--sz-24);padding:0 var(--sp-8);corner-shape:round;border-radius:var(--r-pill);display:inline-flex;align-items:center;gap:var(--sp-8);font-size:12px;line-height:16px;color:var(--hint)}
.mse-details .mse-palette-trigger:hover,.mse-details .mse-swatches button:hover{background:var(--hover);color:var(--ink)}
.mse-details .mse-palette-bars{display:flex;gap:2px}
.mse-details .mse-palette-bars i{width:3px;height:var(--sp-12);corner-shape:round;border-radius:var(--r-tile);background:currentColor}
.mse-details .mse-swatches button{flex:none;width:var(--sz-24);padding:0;position:relative;font-size:16px}
.mse-details .mse-swatches button span{display:block;width:var(--sp-12);height:var(--sp-12);corner-shape:round;border-radius:var(--r-pill)}
.mse-details .mse-swatches [data-color=customColor]{margin-inline-start:var(--sp-8)}
.mse-details .mse-swatches [data-color=customColor]::before{content:"";position:absolute;inset-inline-start:calc(-1 * var(--sp-8));width:1px;height:var(--sp-12);background:var(--dsw-alias-border-l2)}
@media(prefers-reduced-motion:no-preference){
 .mse-details .mse-swatches{animation:mse-tray-enter .16s ease-out}
 .mse-details .mse-seg button,.mse-details .mse-chips button{transition:background-color .14s,color .14s}
}
@keyframes mse-tray-enter{from{opacity:0;transform:translateX(calc(-1 * var(--sp-8)))}to{opacity:1;transform:translateX(0)}}
.mse-details .mse-activity-color-input{position:absolute;right:0;width:1px;height:1px;opacity:0;pointer-events:none}
.mse-details .mse-activity-stage{position:relative}
.mse-details .mse-activity-tooltip{position:absolute;top:calc(-1 * var(--sz-32));z-index:1;left:clamp(min(50%,120px),var(--mse-activity-tooltip-x),max(50%,100% - 120px));transform:translateX(-50%);border-radius:var(--r-ctl);border:1px solid var(--line);background:var(--panel);color:var(--ink);padding:var(--sp-4) var(--sp-8);font-size:12px;line-height:16px;width:max-content;max-width:100%;pointer-events:none}
.mse-details .mse-activity-tooltip[data-edge=left]{left:0;transform:none}
.mse-details .mse-activity-tooltip[data-edge=right]{right:0;left:auto;transform:none}
.mse-details .mse-activity-chart{margin-bottom:var(--sp-16)}
.mse-details .mse-learning-scope{margin:0 0 var(--sp-12);color:var(--dsw-alias-label-secondary);font-size:12px;line-height:16px}
.mse-details .mse-learning-meters{display:grid;gap:var(--sp-12);margin-bottom:var(--sp-12)}
.mse-details .mse-learning-meter-label{display:flex;justify-content:space-between;align-items:baseline;gap:var(--sp-8);margin-bottom:var(--sp-4);font-size:13px;line-height:20px}
.mse-details .mse-learning-value{white-space:nowrap;font-variant-numeric:tabular-nums;color:var(--dsw-alias-label-primary);font-weight:500}
.mse-details .mse-learning-meter,.mse-details .mse-learning-receipt-bar{display:flex;overflow:hidden;height:4px;corner-shape:round;border-radius:var(--r-pill);background:var(--dsw-alias-bg-module-platform)}
.mse-details .mse-learning-meter span{height:100%;corner-shape:round;border-radius:inherit;background:var(--dsw-alias-label-primary)}
.mse-details .mse-learning-receipt-bar{gap:var(--sp-4);margin-bottom:var(--sp-8)}
.mse-details .mse-learning-receipt-bar span{flex-basis:0}
.mse-details .mse-learning-receipts [data-outcome="verified"]{background:var(--dsw-alias-state-success-primary,var(--dsw-alias-state-business-primary))}
.mse-details .mse-learning-receipts [data-outcome="failed"]{background:var(--dsw-alias-state-error-primary)}
.mse-details .mse-learning-receipts [data-outcome="unknown"]{background:var(--dsw-alias-label-tertiary)}
.mse-details .mse-learning-receipts [data-outcome="unsettled"]{background:var(--dsw-alias-label-primary)}
.mse-details .mse-learning-receipts [data-outcome="cancelled"]{background:var(--dsw-alias-border-l2)}
.mse-details .mse-learning-legend,.mse-details .mse-learning-queue{display:flex;flex-wrap:wrap;gap:var(--sp-4) var(--sp-16);margin:0;padding:0;list-style:none;font-size:12px;line-height:20px}
.mse-details .mse-learning-queue{margin-bottom:var(--sp-8);color:var(--dsw-alias-label-secondary)}
.mse-details .mse-learning-legend li{display:inline-flex;align-items:center;gap:var(--sp-4);color:var(--dsw-alias-label-secondary)}
.mse-details .mse-learning-swatch{width:8px;height:8px;corner-shape:round;border-radius:50%;flex:none}
.mse-details .mse-activity-grid{display:grid;grid-template-columns:repeat(var(--mse-activity-weeks),minmax(0,1fr));grid-template-rows:repeat(7,minmax(0,1fr));grid-auto-flow:column;gap:var(--sp-4);width:100%;min-width:0}
.mse-details .mse-activity-week{display:contents}
.mse-details .mse-activity-day{display:block;appearance:none;width:100%;height:auto;min-width:0;min-height:0;aspect-ratio:1;padding:0;border:0;border-radius:var(--r-tile);background:var(--mse-empty-day);font-size:0;line-height:0;cursor:pointer}
.mse-details .mse-activity-chart-panel{--mse-empty-day:color-mix(in srgb,var(--base) 80%,var(--panel))}
.mse-details .mse-activity-scale{display:flex;align-items:center;gap:var(--sp-4);margin-top:var(--sp-8);color:var(--hint);font-size:12px;line-height:16px}
.mse-details .mse-activity-scale>span{margin-inline-end:auto}
.mse-details .mse-activity-scale i{width:var(--sp-8);height:var(--sp-8);border-radius:var(--r-tile);background:var(--mse-empty-day)}
.mse-details .mse-activity-scale i[data-level="1"],.mse-details .mse-activity-day[data-level="1"]{background:color-mix(in srgb,var(--mse-activity-color) 20%,var(--mse-empty-day))}
.mse-details .mse-activity-scale i[data-level="2"],.mse-details .mse-activity-day[data-level="2"]{background:color-mix(in srgb,var(--mse-activity-color) 44%,var(--mse-empty-day))}
.mse-details .mse-activity-scale i[data-level="3"],.mse-details .mse-activity-day[data-level="3"]{background:color-mix(in srgb,var(--mse-activity-color) 72%,var(--mse-empty-day))}
.mse-details .mse-activity-scale i[data-level="4"],.mse-details .mse-activity-day[data-level="4"]{background:color-mix(in srgb,var(--mse-activity-color) 86%,var(--mse-empty-day))}
.mse-details .mse-activity-scale i[data-level="5"],.mse-details .mse-activity-day[data-level="5"]{background:oklch(from var(--mse-activity-color) l c h)}
.mse-details .mse-activity-day[aria-pressed="true"]{outline:2px solid var(--dsw-alias-label-primary);outline-offset:1px}
.mse-details .mse-activity-day:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary);outline-offset:2px;z-index:1}
.mse-details .mse-activity-empty{display:block;width:100%;min-width:0;aspect-ratio:1;background:transparent}
.mse-details .mse-activity-months{display:grid;grid-template-columns:repeat(var(--mse-activity-weeks),minmax(0,1fr));column-gap:var(--sp-4);width:100%;min-width:0;margin-top:var(--sp-8);color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:16px;text-align:left}
.mse-details .mse-activity-months span{min-width:0;white-space:nowrap}
.mse-details .mse-activity-months span[data-short]{visibility:hidden}
.mse-details .mse-activity-months span.mse-activity-month-final{min-width:max-content;overflow:visible;justify-self:end}
@container(max-width:600px){
.mse-details .mse-activity-grid,.mse-details .mse-activity-months{gap:0}
.mse-details .mse-activity-grid .mse-activity-day{border:1px solid transparent;background-clip:padding-box}
.mse-details .mse-activity-day[aria-pressed="true"]{outline-offset:-1px}
}
@container(max-width:520px){
.mse-details .mse-activity-months span:nth-last-child(2){visibility:hidden}
.mse-details .mse-palette[data-open=true]+.mse-activity-tabs{display:none}
}
@container(max-width:440px){
.mse-details .mse-activity-months span:nth-child(even):not(:last-child){visibility:hidden}
.mse-details .mse-activity-months span:first-child{visibility:visible}
.mse-details .mse-activity-day[aria-pressed="true"]{outline-width:1px}

.mse-details .mse-seg{gap:0}
.mse-details .mse-seg button{padding:0 var(--sp-4);font-size:12px}
.mse-details .mse-nav button{padding:0 var(--sp-8)}
.mse-details .mse-settings-value-row .mse-row-side,.mse-details .mse-settings.mse-control-list .mse-row-side{width:144px;max-width:55%}
.mse-details .mse-stepper{gap:0}
.mse-details :is(.mse-metrics:not(.mse-metrics-2),.mse-activity-summary){grid-template-columns:repeat(3,minmax(0,1fr));gap:var(--sp-8)}
.mse-details .stat-item+.stat-item,.mse-details .mse-activity-metric+.mse-activity-metric{padding-left:var(--sp-8)}
.mse-details :is(.mse-metrics,.mse-activity-summary):has([data-wide]){grid-template-columns:minmax(0,1fr)}
.mse-details :is(.mse-metrics,.mse-activity-summary):has([data-wide])>*{border-left:0;padding-left:0}
.mse-details .mse-definition.mse-left{grid-template-columns:minmax(0,1fr);gap:var(--sp-4)}
.mse-details .mse-definition.mse-left dd{margin-bottom:var(--sp-8)}
}
@container(max-width:360px){
.mse-details:lang(en) .mse-nav{display:flex}
.mse-details:lang(en) :is(.mse-nav,.mse-activity-tabs) button{flex:1 0 auto;padding:0}
.mse-details .mse-chips{padding-inline-start:var(--sz-40)}
.mse-details .mse-chip-label{margin-inline-start:calc(-1 * var(--sz-40))}
.mse-details .mse-chips button{padding:0 var(--sp-4);font-size:12px}
}
@container(max-width:320px){
.mse-details .mse-swatches [role=radiogroup]{gap:0}
.mse-details .mse-stepper{grid-template-columns:var(--sz-24) minmax(0,1fr) var(--sz-24)}
.mse-details .mse-row-side .mse-seg button{padding:0}
}
@container(max-width:288px){
.mse-details .mse-nav button{padding:0 var(--sp-4)}
.mse-details .mse-activity-header:has([data-open=true]) h2{display:none}
}

.mse-details,.mse-details :is(.mse-pane,.mse-subpage,.mse-method),[data-mse-scroll-owner]{scrollbar-width:none;-ms-overflow-style:none}
.mse-details::-webkit-scrollbar,.mse-details :is(.mse-pane,.mse-subpage,.mse-method)::-webkit-scrollbar,[data-mse-scroll-owner]::-webkit-scrollbar{display:none;width:0;height:0}
.mse-details .mse-method{font-variant-numeric:tabular-nums}
.mse-details .mse-method-note{color:var(--secondary);font-size:13px;line-height:20px}
.mse-details .mse-method-line{display:flex;align-items:baseline;justify-content:space-between;gap:var(--sp-8);margin:var(--sp-24) 0 var(--sp-4)}
.mse-details .mse-method-line strong{font-weight:550}
.mse-details .mse-method-line span{white-space:nowrap;flex:none}
.mse-details .mse-method-progress,.mse-details .mse-method-buttons{display:flex;gap:var(--sp-4);margin:var(--sp-8) 0 var(--sp-16)}
.mse-details .mse-method-progress span{flex:1;height:4px;background:var(--dsw-alias-border-l2);border-radius:2px}
.mse-details .mse-method-progress span[data-done=true]{background:var(--ink)}
.mse-details .mse-method-buttons{flex-wrap:wrap;gap:var(--sp-8)}
.mse-details .mse-method-buttons button{width:fit-content;min-height:32px;padding:0 var(--sp-12);border:1px solid var(--dsw-alias-settings-card-stroke);border-radius:12px;background:var(--dsw-alias-settings-card-fill)}
.mse-details .mse-method-buttons button:hover{background:var(--hover)}
.mse-details .mse-method-buttons .mse-method-primary{color:var(--panel);background:var(--ink);border-color:var(--ink)}
.mse-details .mse-method-buttons .mse-method-primary:hover{background:var(--ink);opacity:.88}
.mse-details .mse-method ol{list-style:none;margin:var(--sp-16) 0 0;padding:0}
.mse-details .mse-method li{border-top:1px solid var(--dsw-alias-border-l2);padding:var(--sp-16) 0}
.mse-details .mse-method li .mse-method-line{margin:0 0 var(--sp-4)}
.mse-details .mse-method li .mse-method-note{margin-top:var(--sp-4)}
@media(prefers-reduced-motion:no-preference){
.mse-details .mse-method-progress span{transition:background .2s ease}
.mse-details .mse-method-buttons button:active{transform:scale(.97)}
}
`

  const row = (key, title, hint, side, options = {}) => h('div', { key,
    className: `mse-row${options.top === true ? ' mse-row-top' : ''}${options.stacked === true ? ' mse-row-stacked' : ''}`
      + (typeof options.className === 'string' && options.className !== '' ? ` ${options.className}` : '') }, [
    h('div', { key: 'main', className: 'mse-row-main' }, [
      typeof title === 'string' ? h('div', { key: 't', className: 'mse-row-title' }, title) : title,
      hint === null || hint === undefined ? null : h('p', { key: 'h', className: 'mse-hint' }, hint),
    ]),
    side === null || side === undefined ? null : h('div', { key: 'side', className: 'mse-row-side' },
      Array.isArray(side) ? side.filter(node => node !== null && node !== undefined) : [side]),
  ])
  const definition = (key, rows, options = {}) => h('dl', { key,
    className: `mse-definition${options.left === true ? ' mse-left' : ''}` },
  rows.filter(Boolean).flatMap(([label, value], index) => [
    h('dt', { key: `t${index}` }, label),
    h('dd', { key: `d${index}`, title: typeof value === 'string' ? value : undefined }, value),
  ]))
  const metric = (label, value, unit) => h('div', { key: label, className: 'stat-item' }, [
    h('div', { key: 'l', className: 'mse-metric-label' }, label),
    h('div', { key: 'v', className: 'mse-metric-value', 'data-wide': /^\d{6,}$/u.test(String(value)) || undefined }, [h('b', { key: 'b' }, String(value)),
      unit ? h('span', { key: 'u' }, unit) : null]),
  ])

  // One keyboard model for segmented choices, filter chips and the swatch strip.
  function navigateChoice(event, index, size, pick) {
    const delta = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key]
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? size - 1
      : delta ? (index + delta + size) % size : null
    if (next === null) return
    event.preventDefault()
    const button = event.currentTarget.parentElement.querySelectorAll('button')[next]
    button.focus()
    pick(next)
  }

  function Choice({ label, value, options, onChange, disabled, testId, prefix }) {
    return h('div', { className: prefix ? 'mse-chips' : 'mse-seg', role: 'radiogroup',
      'aria-label': label, 'data-mse-choice': testId }, [
      prefix ? h('span', { key: 'label', className: 'mse-chip-label' }, label) : null,
      ...options.map(({ id, label: text }, i) => h('button', {
        key: id, type: 'button', role: 'radio', disabled, 'aria-checked': value === id,
        tabIndex: value === id ? 0 : -1, 'data-value': id, title: text,
        onClick: () => onChange(id),
        onKeyDown: e => navigateChoice(e, i, options.length, n => onChange(options[n].id)),
      }, text)),
    ])
  }

  function settingsTabNavigation(tab, onChange, dict, idPrefix = 'mse') {
    return h('div', { role: 'tablist', 'aria-label': dict.settingsTitle, className: 'mse-seg mse-nav' },
      TABS.map((id, i) => h('button', { key: id, type: 'button', role: 'tab', id: `${idPrefix}-tab-${id}`,
        'aria-selected': tab === id, tabIndex: tab === id ? 0 : -1, 'aria-label': tabLabel(id, dict),
        'aria-controls': `${idPrefix}-pane-${id}`, onClick: () => onChange(id),
        onKeyDown: e => navigateChoice(e, i, TABS.length, n => onChange(TABS[n])),
      }, tabLabel(id, dict))))
  }

  function Stepper({ label, unit, disabled, value, min, max, step, error, description, onEdit, dict }) {
    const move = sign => {
      const number = Number(value)
      const next = Number.isFinite(number) && value !== '' ? number + sign * step : min
      onEdit(String(Math.min(max, Math.max(min, Number(next.toFixed(6))))))
    }
    const adjust = (sign, text) => h('button', { key: sign, type: 'button',
      disabled: disabled || (value !== '' && (sign < 0 ? Number(value) <= min : Number(value) >= max)),
      'aria-label': text + ' ' + label, onClick: () => move(sign) },
      h('svg', { viewBox: '0 0 16 16', width: 16, height: 16, 'aria-hidden': true, focusable: false },
        h('path', { d: sign < 0 ? 'M4 8h8' : 'M4 8h8M8 4v8', stroke: 'currentColor',
          strokeWidth: 1.25, fill: 'none' })))
    return h('div', { className: 'mse-stepper' }, [
      adjust(-1, dict.decrease),
      h('div', { key: 'value', className: 'mse-mid' }, [
        h(Input, { key: 'i', type: 'number', min, max, step: step === 1 ? 'any' : 1,
          inputMode: step === 1 ? 'decimal' : 'numeric', className: 'mse-setting-number',
          'aria-label': label, 'aria-invalid': error !== null, 'aria-describedby': description, disabled,
          value, onChange: e => onEdit(e.currentTarget.value) }),
        h('span', { key: 'u', className: 'mse-unit' }, unit),
      ]),
      adjust(1, dict.increase),
    ])
  }

  // Store only IDs so entering a drill page never freezes a form or an earlier remote snapshot.
  function usePages(dict) {
    const [path, setPath] = React.useState([])
    const root = React.useRef(null)
    const restore = React.useRef(null)
    const pages = new Map()
    const current = path.at(-1)
    const back = () => {
      restore.current = current
      setPath(path.slice(0, -1))
    }
    React.useEffect(() => {
      const panel = root.current
      if (!panel) return
      const trigger = restore.current
      restore.current = null
      const returning = trigger && [...panel.querySelectorAll('[data-mse-drill]')]
        .find(node => node.dataset.mseDrill === trigger)
      const target = returning || panel.querySelector('.mse-back') || (trigger && panel.querySelector('[aria-selected=true]'))
      if (target) {
        target.focus({ preventScroll: true })
        target.scrollIntoView({ block: returning ? 'nearest' : 'start', inline: 'nearest' })
      }
      if (!current) return
      const close = event => {
        if (event.key !== 'Escape' || event.isComposing || !panel.contains(document.activeElement)) return
        event.preventDefault()
        event.stopPropagation()
        back()
      }
      window.addEventListener('keydown', close, true)
      return () => window.removeEventListener('keydown', close, true)
    }, [path])
    const drill = (key, title, body, { id = key, meta, stackMeta } = {}) => {
      pages.set(id, { title, body })
      const labels = (Array.isArray(meta) ? meta : [meta]).filter(Boolean)
      const note = labels.length === 0 ? null : h('span', { key: 'meta', className: 'mse-meta' },
        labels.map((label, i) => h('span', { key: i }, label)))
      return h('button', { type: 'button', key, className: 'mse-drill', 'data-mse-drill': id,
        onClick: () => setPath([...path, id]) }, [
        h('span', { key: 'title', className: stackMeta ? 'mse-summary mse-summary-stack' : 'mse-summary' },
          stackMeta ? [h('span', { key: 'text' }, title), note] : title),
        stackMeta ? null : note,
        h(IconChevronRightOutlineRegular, { key: 'c', className: 'mse-chevron', 'aria-hidden': true }),
      ])
    }
    const page = () => {
      if (!current) return null
      const part = pages.get(current)
      return h('div', { key: current, className: 'mse-subpage', 'data-mse-page': current }, [
        h('button', { type: 'button', key: 'back', className: 'mse-back', onClick: back }, [
          h(IconChevronRightOutlineRegular, { key: 'icon', 'aria-hidden': true }), dict.back,
        ]),
        h('h1', { key: 'title' }, part?.title ?? dict.statusUnreadable),
        part?.body,
      ])
    }
    return { root, drill, page, current }
  }

  /**
   * Two envelopes, both REAL, never assumed: the gateway RemoteResult {ok, value} wraps the
   * HOST business result {ok:true,…} / {ok:false, code}. A failure at either layer is a
   * labelled failure — the page never paints made-up state over it.
   */
  async function callRemote(call, method, input) {
    const result = await call(method, input ?? {})
    if (result === undefined || result === null) throw new Error('empty_result')
    if (result.ok !== true) throw new Error(String(result.code ?? result.error?.code ?? 'remote_failed'))
    const business = result.value
    if (business === undefined || business === null) throw new Error('empty_result')
    if (business.ok !== true) throw new Error(String(business.code ?? 'host_failed'))
    return business
  }

  function useFormSnapshot(form) {
    const [snapshot, setSnapshot] = React.useState(() => form?.getSnapshot() ?? null)
    React.useEffect(() => {
      if (form === undefined || form === null) return undefined
      setSnapshot(form.getSnapshot())
      return form.subscribe(() => setSnapshot(form.getSnapshot()))
    }, [form])
    return snapshot
  }

  const KIND_ZH = { reflect: zh.taskKindReflect, revise: zh.taskKindRevise, digest: zh.taskKindDigest,
    extract: zh.taskKindExtract }

  function LearningOverview({ view, dict, openLessons, drill }) {
    const entries = view.entries ?? []
    let injectedEntries = 0
    let checkedEntries = 0
    let injectedTotal = 0
    let recurrenceTotal = 0
    for (const entry of entries) {
      if (entry.methodStats?.injected > 0) injectedEntries += 1
      if (entry.methodStats?.checkPasses > 0) checkedEntries += 1
      injectedTotal += entry.injected ?? 0
      recurrenceTotal += entry.recurrences ?? 0
    }
    const meter = (label, count) => h('div', { key: label }, [
      h('div', { key: 'label', className: 'mse-learning-meter-label' }, [
        h('span', { key: 'text' }, label),
        h('span', { key: 'value', className: 'mse-learning-value' }, `${count} / ${entries.length}`),
      ]),
      h('div', { key: 'bar', className: 'mse-learning-meter', role: 'meter', 'aria-label': label,
        'aria-valuemin': 0, 'aria-valuemax': entries.length, 'aria-valuenow': count },
      h('span', { style: { width: `${count / entries.length * 100}%` } })),
    ])
    const receipts = (view.recall ?? []).filter(receipt => receipt.offered.length > 0)
    const counts = { verified: 0, failed: 0, unknown: 0, unsettled: 0, cancelled: 0 }
    for (const receipt of receipts) {
      const outcome = receipt.settled !== true ? 'unsettled'
        : Object.hasOwn(counts, receipt.outcome) ? receipt.outcome : 'unknown'
      counts[outcome] += 1
    }
    const outcomes = [
      ['verified', dict.outcomeVerified],
      ['failed', dict.outcomeFailed],
      ['unknown', dict.outcomeUnknown],
      ['unsettled', dict.learningUnsettled],
      ['cancelled', dict.outcomeCancelled],
    ]
    const summary = (label, value) => h('li', { key: label }, [
      label, ' ', h('span', { key: 'value', className: 'mse-learning-value' }, String(value)),
    ])
    return h('section', { className: 'mse-learning-overview' }, [
      h('h2', { key: 'heading', className: 'mse-section-title' }, [
        h('span', { key: 'title' }, dict.existingSection),
        h(Button, { key: 'lessons', variant: 'ghost', size: 'sm', onClick: openLessons }, dict.goLessons),
      ]),
      entries.length === 0 ? h('p', { key: 'empty', className: 'mse-learning-scope' }, dict.learningNoEntries)
        : h(React.Fragment, { key: 'evidence' }, [
          h('p', { key: 'scope', className: 'mse-learning-scope' },
            `${dict.learningCount.replace('{count}', String(entries.length))} · ${dict.learningWindow}`),
          h('div', { key: 'meters', className: 'mse-learning-meters' }, [
            meter(dict.learningInjected, injectedEntries),
            meter(dict.learningChecked, checkedEntries),
          ]),
        ]),
      entries.length === 0 ? null : h('ul', { key: 'totals', className: 'mse-learning-queue' }, [
        summary(dict.existingInjected, injectedTotal),
        summary(dict.existingRecurrences, recurrenceTotal),
      ]),
      h('ul', { key: 'queue', className: 'mse-learning-queue' }, [
        summary(dict.learningPending, view.corrections?.pending ?? 0),
        summary(dict.backlogDays, view.daily?.backlog?.length ?? 0),
        summary(dict.learningInFlight, view.inFlight?.length ?? 0),
      ]),
      receipts.length === 0 ? h('p', { key: 'no-receipts', className: 'mse-learning-scope' }, dict.learningNoReceipts)
        : drill('learning-receipts', dict.learningReceiptTitle,
          h('div', { className: 'mse-learning-receipts' }, [
            h('div', { key: 'bar', className: 'mse-learning-receipt-bar', 'aria-hidden': true },
              outcomes.filter(([outcome]) => counts[outcome] > 0).map(([outcome]) =>
                h('span', { key: outcome, 'data-outcome': outcome, style: { flexGrow: counts[outcome] } }))),
            h('ul', { key: 'legend', className: 'mse-learning-legend' }, outcomes.map(([outcome, label]) =>
              h('li', { key: outcome }, [
                counts[outcome] > 0 ? h('span', { key: 'swatch', className: 'mse-learning-swatch',
                  'data-outcome': outcome, 'aria-hidden': true }) : null,
                label, h('span', { key: 'value', className: 'mse-learning-value' }, String(counts[outcome])),
              ]))),
          ]), { id: 'learning-receipts', meta: String(receipts.length) }),
    ])
  }

  // Mounted only while this drill-in is open. Poll only during work.
  function MethodLab({ control, locale }) {
    const t = (zh, en) => locale === 'en' ? en : zh
    const [state, update] = React.useState(null)
    const [pending, setPending] = React.useState(null)
    const [message, notify] = React.useState('')
    const [problem, fail] = React.useState('')
    const ticket = React.useRef(0)
    const actions = React.useRef(null)
    const refocus = React.useRef(false)
    const status = () => callRemote(control, 'experiment', { action: 'status' })
    const reason = code => ({
      busy: t('有任务在运行，空闲时再试。', 'Try again when the host is idle.'),
      inactive: t('请先启用自适应并解除暂停。', 'Enable adaptive learning and resume first.'),
      changed: t('另一处已更新实验，已重新读取。', 'This experiment changed elsewhere. Refreshed.'),
      interrupted: t('已中止，仅保留已验证的步骤。', 'Interrupted. Verified steps are kept.'),
      'version-mismatch': t('实验记录与当前插件版本不匹配。', 'The journal belongs to another revision.'),
      full: t('实验记录已满。', 'Experiment journal is full.'),
      evidence: t('记录未通过校验，已停止。', 'Journal check failed. Stopped.'),
    })[code] || t('无法完成实验，请重新读取状态。', 'Unable to finish. Refresh experiment status.')
    const v = state?.view
    const busy = Boolean(pending || state?.busy)
    React.useEffect(() => {
      if (refocus.current && document.activeElement === document.body)
        actions.current?.querySelector('button:not(:disabled)')?.focus({ preventScroll: true })
      if (!busy) refocus.current = false
    }, [busy])
    async function act(action) {
      refocus.current = !!actions.current?.contains(document.activeElement)
      const id = ++ticket.current
      setPending(action)
      fail('')
      notify('')
      try {
        const result = await callRemote(control, 'experiment', { action, expected: v.sequence })
        if (ticket.current !== id) return
        if (action === 'stop') {
          const next = await status()
          if (ticket.current !== id) return
          update(next)
          notify(t('停止后仅保留已验证的步骤。', 'Only verified steps are kept on stop.'))
        } else {
          update(result)
          if (result.verification) {
            const { checks, legacy } = result.verification
            notify(t('复核通过 ' + checks + ' 项，历史回归 ' + legacy + ' 项。', checks + ' checks and ' + legacy + ' regressions passed.'))
          } else if (action === 'rollback') notify(t('已撤回上一步。', 'Last step rolled back.'))
          else if (action === 'restore') notify(t('已重新验证并恢复。', 'Rechecked and restored.'))
        }
      } catch (e) {
        if (ticket.current !== id) return
        fail(reason(e.message))
        const next = await status().catch(() => null)
        if (ticket.current === id) update(next)
      } finally { if (ticket.current === id) { ticket.current++; setPending(null) } }
    }
    React.useEffect(() => {
      let live = true
      const id = ticket.current
      status().then(s => { if (live && ticket.current === id) update(s) })
        .catch(e => { if (live && ticket.current === id) fail(reason(e.message)) })
      return () => { live = false; ticket.current++ }
    }, [control])
    React.useEffect(() => {
      if (!busy) return undefined
      let live = true
      let timer
      const tick = async () => {
        const id = ticket.current
        const next = await status().catch(() => null)
        if (!live) return
        if (id === ticket.current && next) update(next)
        timer = setTimeout(tick, 450)
      }
      timer = setTimeout(tick, 300)
      return () => { live = false; clearTimeout(timer) }
    }, [busy, control])
    if (!v) return h('p', { role: problem ? 'alert' : 'status' }, problem || t('正在读取实验记录…', 'Reading journal…'))
    const phase = {
      start: t('核对上次结果', 'Checking prior evidence'),
      search: t('寻找遗漏的条件', 'Looking for missing conditions'),
      predicate: t('学习新的判断依据', 'Learning a new observation'),
      validation: t('用其他任务复核', 'Checking other tasks'),
      verify: t('重放已保留的方法', 'Replaying saved methods'),
      saved: t('已记录这一步', 'Step recorded'),
    }
    const stop = {
      budget: t('本轮已完成', 'Round complete'),
      'no-gain': t('未找到新收益，已停止', 'No further gain'),
      'failed-transfer': t('新方法未通过迁移验证', 'Transfer check failed'),
      'rolled-back': t('停在撤回的位置', 'Rolled back'),
    }
    const names = {
      history: t('缩减旧反例', 'Reduce an old failure'),
      atom: t('只改变一个条件', 'Change one condition'),
      joint: t('联动两个条件', 'Combine conditions'),
      interaction: t('复用组合反例', 'Replay a joint exception'),
      refute: t('用反例设计新实验', 'Build from a counterexample'),
      predicate: t('识别反馈顺序', 'Learn a feedback pattern'),
    }
    const fault = {
      'fixed-fallback': t('两种办法都被否决后仍给出提案', 'Proposal despite two vetoes'),
      'regressed-dedup-id': t('相同编号下漏掉第二次负反馈', 'Lost a second veto under the same ID'),
      'late-veto': t('后来的负反馈未生效', 'A later veto was ignored'),
      'sibling-veto': t('同一编号下漏掉另一项否决', 'A related veto was lost'),
    }
    function insight(m) {
      if (m.pairExample) {
        const fields = { result: '结果', action: '动作', target: '目标', cost: '成本',
          id: '编号', outcome: '状态', mode: '模式', verified: '核验标记' }
        const pair = m.pairExample.map(([area, n, k]) => t(
          (area === 'm' ? '' : (area === 'o' ? '观察' : '反馈') + (n + 1) + ' 的') + fields[k],
          (area === 'm' ? '' : (area === 'o' ? 'observation ' : 'feedback ') + (n + 1) + ' ') + k))
        return t(pair.join('和') + '，分别改没影响，一起改就失效。', 'Only the joint change breaks the check — ' + pair.join(' and ') + '.')
      }
      if (m.pattern) {
        const words = { improved: '改善', regressed: '变差', unchanged: '不变', unknown: '未知', unverified: '未核验' }
        return m.pattern.map(([branch, vote]) => (branch ? 'B ' : 'A ') + t(words[vote], vote)).join(' → ')
      }
      return null
    }
    const count = v.methods.length
    const statusText = busy ? (phase[state.stage] || t('处理中…', 'Working…')) :
      (stop[v.stop] || (count ? t('可以继续', 'Ready to continue') : t('还未开始', 'Ready')))
    const button = (action, label, primary = false) => h('button', { key: action, type: 'button',
      className: primary ? 'mse-method-primary' : '', 'data-method-action': action, onClick: () => act(action),
      disabled: action === 'stop' ? pending === 'stop' : busy || (v.space === 0 && action !== 'verify') }, label)
    return h('section', { className: 'mse-method', 'data-method-count': count, 'data-method-busy': String(busy) },
      h('p', { className: 'mse-method-note' }, t('在合成数据上找盲区、出对照题。换到其他任务后多检出故障，且旧命中不丢，才用于自检。',
        'Explore synthetic cases only. Use a method in self-checks when it catches more on other tasks without losing prior detections.')),
      h('div', { className: 'mse-method-line' },
        h('strong', { role: 'status' }, statusText),
        h('span', null, t('保留 ', 'Saved ') + count + ' / ' + v.limit)),
      h('div', { className: 'mse-method-progress', 'aria-hidden': true },
        Array.from({ length: v.limit }, (_, i) => h('span', { key: i, 'data-done': String(i < count) }))),
      h('div', { className: 'mse-method-buttons', ref: actions },
        busy ? button('stop', t('停止', 'Stop'), true) : !v.stop && button('run', t('运行一轮', 'Run round'), true),
        !busy && !v.stop && button('step', t('只做一步', 'Single step')),
        !busy && v.canRestore && button('restore', t('恢复', 'Restore'), true),
        !busy && count > 0 && button('verify', t('复核', 'Verify'), !v.canRestore && !!v.stop),
        !busy && v.canRollback && button('rollback', t('撤回上一步', 'Roll back'))),
      problem && h('p', { className: 'mse-error', role: 'alert' }, problem),
      message && h('p', { role: 'status', className: 'mse-method-note' }, message),
      count > 0 && h('div', { className: 'mse-method-line' },
        h('strong', null, t('内部检出次数', 'Internal detections')),
        h('span', null, v.before + ' → ' + v.after)),
      h('p', { className: 'mse-method-note' }, t('每组 48 题。同一种故障在不同任务、不同顺序下分别计数。实验不调用模型，不写入学习库。',
        '48 tests per group. Each task and ordering counts separately. No model calls or learning store writes.')),
      h('ol', null, v.methods.map(m => h('li', { key: m.index },
        h('div', { className: 'mse-method-line' },
          h('strong', null, m.index + '. ' + names[m.source]),
          h('span', null, '+' + m.transfer)),
        h('p', null, m.labels.map(name => fault[name] || name).join(t('、', ', '))),
        insight(m) && h('p', { className: 'mse-method-note' }, insight(m)),
        h('p', { className: 'mse-method-note' },
          m.parent > 0 && t('沿用第 ' + m.parent + ' 步 · ', 'Uses step ' + m.parent + ' · '),
          t('单项例外 ' + m.exceptions + ' / ' + m.observed + ' · 组合例外 ' + m.pairHits + ' / ' + m.pairTrials,
            'Single ' + m.exceptions + '/' + m.observed + ' · Paired ' + m.pairHits + '/' + m.pairTrials))))))
  }

  function MsePanel(props) {
    const locale = typeof props.useLocale === 'function'
      ? props.useLocale(snapshot => snapshot.active) : props.locale
    const dict = locale === 'en' ? { ...zh, ...en } : zh
    const dateText = at => Number.isFinite(at) ? new Date(at).toLocaleString(
      locale === 'en' ? 'en-US' : 'zh-CN', { hour12: false }) : '—'
    const colon = locale === 'en' ? ': ' : '：'
    const listSeparator = locale === 'en' ? ', ' : '、'
    const typeLabels = locale === 'en' ? TYPE_EN : TYPE_ZH
    const statusLabels = locale === 'en' ? STATUS_EN : STATUS_ZH
    const storageReasonLabels = locale === 'en' ? { ...STORAGE_REASON_ZH,
      invalid_memory: en.storageInvalidMemory, invalid_store: en.storageInvalidStore,
      state_unavailable: en.storageUnavailable, invalid_state_root: en.storageUnavailable,
      capacity: en.storageCapacity, entry_capacity: en.storageCapacity,
      durability_unconfirmed: en.storageDurability, lock_busy: en.storageBusy,
      ENOSPC: en.storageCapacity, EIO: en.storageUnavailable, EACCES: en.storageUnavailable,
      EROFS: en.storageUnavailable, transaction_async: en.storageUnavailable,
      transaction_reentry: en.storageUnavailable } : STORAGE_REASON_ZH
    const waitLabels = locale === 'en' ? WAIT_EN : WAIT_ZH
    const nextLabels = locale === 'en' ? NEXT_EN : NEXT_ZH
    const kindLabels = locale === 'en' ? { reflect: en.taskKindReflect, revise: en.taskKindRevise,
      digest: en.taskKindDigest, extract: en.taskKindExtract } : KIND_ZH
    const outcomeLabels = locale === 'en' ? { completed: en.outcomeCompleted, aborted: en.outcomeAborted,
      verified: en.outcomeVerified, failed: en.outcomeFailed, cancelled: en.outcomeCancelled,
      unknown: en.outcomeUnknown } : OUTCOME_ZH
    const stageLabels = locale === 'en' ? { admission: en.rsiStageAdmission, probe: en.rsiStageProbe,
      tool_result: en.rsiStageToolResult, pending: en.rsiStagePending, settled: en.rsiStageSettled } : RSI_STAGE_ZH
    const resultLabels = locale === 'en' ? { created: en.rsiResultCreated, holdout_hit: en.rsiResultHoldout,
      holdout_miss: en.rsiResultMiss,
      negative_control: en.rsiResultControl, approved: en.rsiResultApproved, rejected: en.rsiResultRejected,
      isolated: en.rsiResultIsolated, unknown: en.rsiResultUnknown,
      feature_refused: en.rsiResultFeatureRefused } : RSI_RESULT_ZH
    const rsiReasonLabels = locale === 'en' ? RSI_REASON_EN : RSI_REASON_ZH
    const terminalLabel = code => locale === 'en'
      ? code === null || code === undefined ? null : TERMINAL_EN[code] ?? code : terminalZh(code)
    const reasonLabels = locale === 'en' ? { ...REASON_ZH, no_correction: 'Not a reusable correction',
      one_off: 'One-off adjustment', uncertain: 'Durability is uncertain', generic_advice: 'Generic advice rejected',
      negation_or_scope_dropped: 'Negation or scope was lost; rejected', evidence_not_verbatim: 'Evidence did not match the original wording',
      invalid_result: 'Invalid output; rejected', duplicate: 'Duplicate; not saved again', unknown_cost: 'Unknown cost; held without replay',
      extract_invalid: 'Invalid extraction; rejected', session_unattributed: 'Session is not in a registered workspace',
      registry_unavailable: 'Workspace registry is unavailable', turn_material_outside: 'Turn referenced an external file',
      material_outside_reference: 'Material referenced an external file', tool_material_outside: 'Tool material referenced an external path',
      tool_output_outside: 'Failure output referenced an external path', source_unverified: 'Source could not be verified',
      material_unverified: 'External material could not be verified', store_unavailable: 'Memory is unavailable; write skipped',
      entry_capacity: 'Memory is full; entry was held or rejected',
      recall_strategy_capacity: 'Current or in-validation recall strategies occupy all slots; existing recall remains available',
      user_correction: 'Rule retired after user correction',
      temporary_scope: 'Temporary scope; not saved as a rule', model_uncertain: 'Durability uncertain; not saved',
      scope_uncertain: 'Scope unclear; not saved' } : REASON_ZH
    const revisionLabels = locale === 'en' ? { matched_recurrence: 'Similar failure recurred',
      matched_recurrence_late: 'Late similar failure', check_failed: 'Check failed',
      check_failed_late: 'Late check failure', check_passed: 'Check passed',
      check_passed_late: 'Late check pass', legacy_superseded_partial: 'Legacy snapshot was partial',
      user_correction: 'User correction', retired: 'Retired' } : REVISION_REASON_ZH
    const basisLabels = locale === 'en' ? { current_message: 'Current message',
      scope_conservative_project: 'Conservative project scope', legacy_intent: 'Legacy intent',
      model_one_off: 'Model judged one-off', model_uncertain: 'Model judged uncertain',
      legacy_uncertain: 'Legacy uncertain', temporary_sentence: 'Temporary wording', structured_work_order: 'One-off work order',
      invalid_row: 'Invalid model row', project_without_attributed_cwd: 'Project attribution unknown',
      scope_uncertain_no_project: 'Scope unclear; no project', invalid_rows: 'Invalid model rows' } : BASIS_ZH
    const basisText = value => String(value ?? '').split(';').filter(Boolean).map(part => {
      const turn = part.match(/^context_turn_(.+)$/u)
      return turn === null ? (basisLabels[part] ?? part) : `${locale === 'en' ? 'Turn ' : '引用第'}${turn[1]}${locale === 'en' ? '' : '轮'}`
    }).join(locale === 'en' ? '; ' : '；')
    const contextOmittedText = value => String(value ?? '').split(',').filter(Boolean)
      .map(code => reasonLabels[code] ?? code).join(locale === 'en' ? '; ' : '；')
    const call = props.call
    const control = props.control
    const form = props.form
    const surface = props.surface ?? 'settings'
    const idPrefix = surface === 'settings' ? 'mse' : 'mse-bundle'
    const [tab, setTab] = React.useState(props.initialTab ?? 'overview')
    const { root, drill, page, current } = usePages(dict)
    // The host, not this plugin, owns scrolling. Mark only the nearest
    // scrolling surface while this panel is actually inside it.
    React.useEffect(() => {
      let owner = root.current?.parentElement
      while (owner && !['auto', 'scroll'].includes(getComputedStyle(owner).overflowY))
        owner = owner.parentElement
      if (!owner) return
      owner.setAttribute('data-mse-scroll-owner', '')
      return () => owner.removeAttribute('data-mse-scroll-owner')
    }, [root])
    const [hourDraft, setHourDraft] = React.useState(null)
    const [reloadToken, setReloadToken] = React.useState(0)
    const [filter, setFilter] = React.useState({ type: '', status: '' })
    const [activityMode, setActivityMode] = React.useState('day')
    const [activityDate, setActivityDate] = React.useState(null)
    const [activityColor, setActivityColorState] = React.useState(readActivityColor())
    const [activityTooltip, setActivityTooltip] = React.useState(null)
    const activityTabRefs = React.useRef([])
    const [shell, setShell] = React.useState({ status: 'loading', value: null, error: null })
    // Three-state like the original: "we could not read it" is NOT "it is running".
    const [controlState, setControlState] = React.useState({ status: 'unknown', paused: null })
    const [wakeDraft, setWakeDraft] = React.useState(null)
    const [wakeError, setWakeError] = React.useState(null)
    const [recallDraft, setRecallDraft] = React.useState(null)
    const [recallError, setRecallError] = React.useState(null)
    const [modelDraft, setModelDraft] = React.useState(null)
    const [saveState, setSaveState] = React.useState(null)
    const generation = React.useRef(0)
    const formSnapshot = useFormSnapshot(form)
    const reading = shell.status === 'loading'
    const reloadStatus = () => {
      setShell(current => ({ ...current, status: 'loading' }))
      setReloadToken(current => current + 1)
    }

    React.useEffect(() => {
      const mine = generation.current + 1
      generation.current = mine
      setShell(current => current.status === 'loading' ? current : { ...current, status: 'loading' })
      void (async () => {
        try {
          const business = await callRemote(call, 'status')
          if (generation.current !== mine) return
          const view = business.view
          if (view == null) throw new Error(dict.statusUnreadable)
          if (view.storage?.available === false) {
            setShell({ status: 'error', value: null,
              error: storageReasonLabels[view.storage.reason] ?? dict.statusUnreadable })
            setControlState({ status: 'unknown', paused: null })
          } else {
            setShell({ status: 'ready', value: view, error: null })
            setControlState({ status: 'ready', paused: view.paused === true })
          }
        } catch (error) {
          if (generation.current !== mine) return
          setShell(current => ({ ...current, status: 'error', error: String(error?.message ?? error) }))
          setControlState({ status: 'unknown', paused: null })
        }
      })()
    }, [call, reloadToken])

    // Settings writes go through the REAL ConfigForm with its revision fence: one atomic
    // mutate(ops, revision); a refusal re-reads the truth instead of faking the switch.
    const mutateSettings = async values => {
      const snapshot = form?.getSnapshot?.() ?? null
      if (snapshot === null || snapshot.status !== 'ready' || snapshot.writable === false) {
        setSaveState({ kind: 'error', detail: dict.settingsSaveFailed })
        return false
      }
      const ops = Object.entries(values)
        .filter(([field, value]) => snapshot.value?.[field] !== value)
        .map(([field, value]) => ({ op: 'set', path: [field], value }))
      if (ops.length === 0) return true
      setSaveState({ kind: 'saving' })
      try {
        const ok = await form.mutate(ops, snapshot.revision)
        if (ok !== true) throw new Error('refused')
        setSaveState(null)
        return true
      } catch {
        setSaveState({ kind: 'error', detail: dict.settingsSaveFailed })
        reloadStatus()
        return false
      }
    }
    const settings = formSnapshot?.status === 'ready' ? formSnapshot.value : null
    const saving = saveState?.kind === 'saving'
    const canEdit = settings !== null && settings !== undefined && formSnapshot.writable !== false && !saving
    const learningOn = settings == null ? null
      : settings.enabled !== false && settings.reflectionEnabled !== false
    const effectiveStatus = learningOn === false ? dict.effectiveOff
      : controlState.paused === true ? dict.effectivePaused : dict.effectiveRunning
    const setLearning = next => {
      const values = next && settings?.reflectionEnabled === false
        ? { enabled: true, reflectionEnabled: true } : { enabled: next }
      return mutateSettings(values)
    }

    const togglePause = async () => {
      if (reading || controlState.status !== 'ready') return
      const next = !(controlState.paused === true)
      setControlState({ ...controlState, status: 'updating' })
      try {
        const result = await callRemote(control, 'pause', { paused: next })
        setControlState({ status: 'ready', paused: result.paused === true })
        setSaveState(null)
      } catch (error) {
        setSaveState({ kind: 'error', detail: reasonLabels[error?.message] ?? dict.settingsSaveFailed })
        setControlState({ status: 'unknown', paused: null })
        reloadStatus()
      }
    }
    const savedInterval = settings == null ? null : (settings.wakeIntervalMs ?? 600_000)
    const invalidHour = hourDraft !== null && !/^(?:[01]\d|2[0-3]):00$/u.test(hourDraft)
    const hasOverviewSettingsDraft = hourDraft !== null || wakeDraft !== null || recallDraft !== null
    const saveOverviewSettings = async () => {
      const values = {}
      let valid = !invalidHour
      if (hourDraft !== null && !invalidHour) values.dailyHour = Number(hourDraft.slice(0, 2))
      if (wakeDraft !== null) {
        const minutes = Number(wakeDraft)
        if (!Number.isFinite(minutes) || minutes < 1 || minutes > 60) {
          setWakeError(dict.invalidWake)
          valid = false
        } else {
          setWakeError(null)
          values.wakeIntervalMs = Math.round(minutes * 60_000)
        }
      }
      if (recallDraft !== null) {
        const value = String(recallDraft).trim()
        const tokens = Number(value)
        if (!/^\d+$/u.test(value) || !Number.isSafeInteger(tokens)
          || tokens < RECALL_TOKEN_MIN || tokens > RECALL_TOKEN_MAX) {
          setRecallError(dict.recallTokenRange)
          valid = false
        } else {
          setRecallError(null)
          values.maxContextTokens = tokens
        }
      }
      if (!valid) return false
      if (await mutateSettings(values)) {
        setHourDraft(null)
        setWakeDraft(null)
        setWakeError(null)
        setRecallDraft(null)
        setRecallError(null)
        return true
      }
      return false
    }
    const savedModel = {
      modelProvider: settings?.modelProvider ?? '',
      modelId: settings?.modelId ?? '',
      reasoningEffort: settings?.reasoningEffort ?? '',
    }
    const model = modelDraft ?? savedModel
    const editModel = (field, value) => setModelDraft(current => ({ ...(current ?? savedModel), [field]: value }))
    // Both actions become disabled. Keep Escape inside the drill page as focus moves.
    const focusModelBack = () => root.current?.querySelector('.mse-back')?.focus({ preventScroll: true })
    const saveModel = async () => {
      const provider = model.modelProvider.trim()
      const id = model.modelId.trim()
      if ((provider === '') !== (id === '')) {
        setSaveState({ kind: 'error', detail: dict.invalidModel })
        return
      }
      if (provider.length > 32 || id.length > 64 || /[\u0000-\u001f\u007f]/u.test(provider + id)) {
        setSaveState({ kind: 'error', detail: dict.modelLimit })
        return
      }
      focusModelBack()
      if (await mutateSettings({ modelProvider: provider, modelId: id,
        reasoningEffort: id === '' ? '' : model.reasoningEffort })) setModelDraft(null)
    }
    const auditedRetry = async ticket => {
      if (reading || shell.error !== null) return
      try { await callRemote(control, 'retryRequest', { ticket }) }
      catch (error) { setSaveState({ kind: 'error', detail: String(error?.message ?? error) }) }
      reloadStatus()
    }

    const view = shell.value
    const dailyBacklog = view?.daily?.backlog ?? []
    const dailyPartial = (view?.daily?.daysProcessed ?? []).filter(item => item.partial)

    // ── 常规 ──────────────────────────────────────────────────────────────────────────────
    const legacyRecallBytes = settings?.maxContextBytes ?? 768
    const configuredRecallTokens = settings?.maxContextTokens
    const recallTokenLimit = Number.isSafeInteger(configuredRecallTokens)
      && configuredRecallTokens >= RECALL_TOKEN_MIN && configuredRecallTokens <= RECALL_TOKEN_MAX
      ? configuredRecallTokens : legacyRecallBytes >= 768 ? 512 : null
    const effectiveLegacyRecallBytes = Number.isSafeInteger(legacyRecallBytes)
      ? Math.min(768, Math.max(128, legacyRecallBytes)) : 768
    const recallHint = recallError !== null
      ? h('span', { id: 'mse-recall-error', className: 'mse-error', role: 'alert' }, recallError)
      : recallTokenLimit === null
        ? h('span', { id: 'mse-recall-hint' },
          dict.recallLegacyActive.replace('{bytes}', String(legacyRecallBytes))
            .replace('{effective}', String(effectiveLegacyRecallBytes)))
        : null
    const runtimeSettings = tab === 'overview' ? [
      h('h2', { key: 'runtime-group', className: 'mse-section-title' }, [
        dict.runtimeGroup,
        shell.status === 'ready' && Array.isArray(view?.entries)
          ? h('span', { key: 'count', className: 'mse-library-size' },
            dict.librarySize.replace('{count}', String(view.entries.length))) : null,
      ]),
      h('div', { key: 'learning-settings', className: 'mse-control-list' }, [
        row('enabled', dict.learning, dict.learningHelp,
          h(Switch, { key: 'sw', label: dict.learning, checked: learningOn === true,
            disabled: !canEdit, onChange: setLearning })),
        row('recall-limit', dict.recallBytes, recallHint ?? dict.budgetHint,
          h(Stepper, { label: dict.recallBytes, unit: dict.recallTokenUnit, dict, disabled: !canEdit,
            min: RECALL_TOKEN_MIN, max: RECALL_TOKEN_MAX, step: 128, error: recallError,
            description: recallError !== null ? 'mse-recall-error' : recallTokenLimit === null ? 'mse-recall-hint' : undefined,
            value: recallDraft ?? (recallTokenLimit === null ? '' : String(recallTokenLimit)),
            onEdit: value => { setRecallDraft(value); setRecallError(null) } }), { className: 'mse-settings-value-row' }),
      ]),
      h('h2', { key: 'schedule-group', className: 'mse-section-title' }, dict.scheduleGroup),
      h('div', { key: 'schedule-settings', className: 'mse-control-list' }, [
        row('pause', dict.pauseControl, dict.costHint,
          h(Button, { key: 'b', variant: 'outline', size: 'sm', className: 'mse-pause', onClick: togglePause,
            disabled: reading || controlState.status !== 'ready' },
            controlState.paused === true ? dict.resume : dict.pause)),
        row('wake', dict.wakeInterval, wakeError === null ? null
          : h('span', { id: 'mse-wake-error', className: 'mse-error', role: 'alert' }, wakeError),
          h(Stepper, { label: dict.wakeInterval, unit: dict.minuteUnit, dict, disabled: !canEdit,
            min: 1, max: 60, step: 1, error: wakeError, description: wakeError !== null ? 'mse-wake-error' : undefined,
            value: wakeDraft ?? (savedInterval === null ? '' : String(savedInterval / 60_000)),
            onEdit: value => { setWakeDraft(value); setWakeError(null) } }), { className: 'mse-settings-value-row' }),
        row('daily-hour', dict.dailyHour,
          h('span', { id: `${idPrefix}-hour-tip`, className: invalidHour ? 'mse-error' : undefined,
            role: invalidHour ? 'alert' : undefined }, invalidHour ? dict.invalidTime : dict.dailyLocalTime),
          h(Input, { className: 'mse-setting-text', type: 'text', placeholder: 'HH:00',
            'aria-label': dict.dailyHour, 'aria-invalid': invalidHour, 'aria-describedby': `${idPrefix}-hour-tip`,
            value: hourDraft ?? (settings == null ? '' : String(settings.dailyHour ?? 23).padStart(2, '0') + ':00'),
            disabled: !canEdit, onChange: event => setHourDraft(event.currentTarget.value) }),
          { className: 'mse-settings-value-row' }),
      ]),
      h('h2', { key: 'more', className: 'mse-section-title' }, dict.more),
      h('div', { key: 'advanced-settings', className: 'mse-control-list mse-settings-advanced' }, [
        drill('background-model', dict.modelSettings, [
          h('div', { key: 'controls', className: 'mse-settings mse-control-list' }, [
          row('provider', dict.modelProvider, null, h(Input, { key: 'i', className: 'mse-setting-text',
            'aria-label': dict.modelProvider, value: model.modelProvider, maxLength: 32,
            disabled: !canEdit, onChange: event => editModel('modelProvider', event.currentTarget.value) })),
          row('model', dict.modelId, null, h(Input, { key: 'i', className: 'mse-setting-text',
            'aria-label': dict.modelId, value: model.modelId, maxLength: 64,
            disabled: !canEdit, onChange: event => editModel('modelId', event.currentTarget.value) })),
          row('effort', dict.reasoningEffort, null, h(Choice, { label: dict.reasoningEffort,
            value: model.reasoningEffort, options: [{ id: '', label: dict.defaultEffort },
              { id: 'low', label: dict.effortLow }, { id: 'medium', label: dict.effortMedium },
              { id: 'high', label: dict.effortHigh }],
            testId: 'reasoning-effort', disabled: !canEdit || model.modelId.trim() === '',
            onChange: value => editModel('reasoningEffort', value) })),
          ]),
          h('p', { key: 'note', className: 'mse-hint' }, [dict.modelNote, ' ', dict.costHint]),
          h('div', { key: 'actions', className: 'mse-settings-actions' }, [
            h(Button, { key: 'cancel', variant: 'ghost', size: 'sm',
              disabled: saving || modelDraft === null,
              onClick: () => { focusModelBack(); setModelDraft(null); setSaveState(null) } }, dict.cancelSetting),
            h(Button, { key: 'save', variant: 'outline', size: 'sm', disabled: !canEdit || modelDraft === null,
              'aria-label': `${dict.saveSetting} · ${dict.modelSettings}`, onClick: saveModel }, dict.saveSetting),
          ]),
        ], { id: 'background-model', meta: settings == null ? '—'
          : savedModel.modelProvider && savedModel.modelId ? summaryText(savedModel.modelId, 32) : dict.modelFromSource }),
        drill('more-how', dict.info, [
          row('learning', dict.learning, dict.moreHow),
          row('daily', dict.dailyHour, dict.dailyLocalTime),
          row('model', dict.modelSettings, dict.modelUse + (locale === 'en' ? '. ' : '。') + dict.costHint),
        ]),
      ]),
      h('div', { key: 'overview-actions', className: 'mse-overview-actions', hidden: !hasOverviewSettingsDraft }, [
        h('span', { key: 'note', className: 'mse-unit' }, dict.unsaved),
        h(Button, { key: 'cancel', variant: 'ghost', size: 'sm',
          'aria-label': dict.cancelChanges,
          disabled: !canEdit || !hasOverviewSettingsDraft,
          onClick: () => {
            setHourDraft(null)
            setWakeDraft(null)
            setWakeError(null)
            setRecallDraft(null)
            setRecallError(null)
          } }, dict.cancelChanges),
        h(Button, { key: 'save', variant: 'outline', size: 'sm',
          'aria-label': dict.saveSettings,
          disabled: !canEdit || !hasOverviewSettingsDraft || invalidHour,
          onClick: saveOverviewSettings }, dict.saveSettings),
      ]),
    ] : null
    const overviewPanel = tab === 'overview' ? h(React.Fragment, { key: 'overview' }, [
      h('div', { key: 'settings', className: 'mse-settings', 'aria-busy': saving }, runtimeSettings),
      view?.daily?.lastSummary?.summary || dailyBacklog.length > 0 || dailyPartial.length > 0
        ? h('h2', { key: 'sec', className: 'mse-section-title' }, dict.dailySection) : null,
      view === null || (dailyBacklog.length === 0 && dailyPartial.length === 0) ? null
        : drill('daily-detail', dict.backlogDays,
          definition('daily-audit', [
            [dict.backlogDays, dailyBacklog.length === 0 ? dict.none : dailyBacklog.join(listSeparator)],
            dailyPartial.length === 0 ? null : [dict.dailyPartialLine,
              dailyPartial.map(item => `${item.day} (${dict.dailyExcludedLine} ${item.excluded})`).join(listSeparator)],
          ], { left: true }), { id: 'daily-detail', meta: String(dailyBacklog.length) }),
      view?.daily?.lastSummary?.summary
        ? drill('summary', dict.lastSummaryLine,
          h('p', { className: 'mse-detail-text' }, view.daily.lastSummary.summary),
          { id: 'last-summary', meta: view.daily.lastSummary.day })
        : null,
    ]) : null

    // ── 经验 ──────────────────────────────────────────────────────────────────────────────
    const entries = view?.entries ?? []
    const shown = entries.filter(entry => (filter.type === '' || entry.type === filter.type)
      && (filter.status === '' || (statusLabels[entry.status] ?? entry.status) === filter.status))
    const renderEntry = (entry, grouped = false) => drill(`e-${entry.id}`,
      summaryText(grouped ? [entry.applicability,
        entry.exclusions && (locale === 'en' ? 'Except ' : '例外 · ') + entry.exclusions]
        .filter(Boolean).join(' · ') || entry.instruction : entry.instruction, 64),
      h(React.Fragment, null, [
        h('p', { key: 'full', className: 'mse-detail-text' }, entry.instruction),
        definition('d', [
          ['ID', entry.id],
          [dict.version, `${entry.version}${entry.parentVersion ? ` ← ${entry.parentVersion}` : ''}`],
          [dict.scope, entry.visibility === 'scoped'
            ? `${dict.scopeScoped}（${entry.scopeHash ?? '—'}）` : dict.scopeGlobal],
          [dict.filterStatus, statusLabels[entry.status] ?? entry.status],
          [dict.injectedCount, String(entry.injected)],
          [dict.recurrenceCount, String(entry.recurrences)],
          [dict.updatedAt, dateText(entry.updatedAt)],
          entry.environmentHash ? [locale === 'en' ? 'Environment' : '环境', entry.environmentHash] : null,
          entry.exclusions ? [locale === 'en' ? 'Exceptions' : '例外', entry.exclusions] : null,
          entry.evidenceHash ? [dict.evidenceHash, String(entry.evidenceHash).slice(0, 12)] : null,
          entry.applicability ? [dict.applicabilityLine, entry.applicability] : null,
          // EVOLUTION016: appended rows inside the SAME detail disclosure — no new page,
          // no duplicated metadata column, no invented numbers.
          [dict.versionWindowLabel, `${entry.methodStats?.version ?? entry.version} · `
            + (entry.methodStats?.coverage === 'since_upgrade'
              ? dict.coverageSinceUpgrade : dict.coverageComplete)],
          [dict.windowInjected, `${entry.methodStats?.injected ?? 0} · `
            + `${dict.recurrenceCount} ${entry.methodStats?.recurrences ?? 0} · `
            + `${dict.windowChecks} ${entry.methodStats?.checkPasses ?? 0}/${entry.methodStats?.checkFails ?? 0}`],
          entry.recentRevision
            ? [dict.recentRevisionLabel, `v${entry.recentRevision.version} · `
              + `${revisionLabels[entry.recentRevision.reason] ?? entry.recentRevision.reason} · ${dateText(entry.recentRevision.at)}`]
            : [dict.recentRevisionLabel, dict.recentRevisionNone],
        ], { left: true }),
        entry.failurePattern ? h('p', { key: 'failure', className: 'mse-hint' },
          [locale === 'en' ? 'Failure' : '失败情形', entry.failurePattern].join(' · ')) : null,
        Array.isArray(entry.steps) && entry.steps.length > 0
          ? h('p', { key: 's', className: 'mse-hint' },
            `${dict.fixSteps}${colon}${entry.steps.join(locale === 'en' ? '; ' : '；')}`) : null,
        entry.check?.check ? h('p', { key: 'c', className: 'mse-hint' },
          [dict.checkMethod, entry.check.check, entry.check.expected].filter(Boolean).join(' · ')) : null,
      ]), { id: `e-${entry.id}`, stackMeta: true,
        meta: [typeLabels[entry.type] ?? entry.type, statusLabels[entry.status] ?? entry.status,
          entry.guard ? dict.modeGuard : null,
          entry.visibility === 'scoped' ? dict.scopeScoped : dict.scopeGlobal,
          `v${entry.version}`] })
    function renderFamilies() {
      const groupBy = (rows, keyOf) => {
        const groups = new Map()
        for (const row of rows) {
          const key = keyOf(row)
          if (!groups.has(key)) groups.set(key, [])
          groups.get(key).push(row)
        }
        return [...groups.values()]
      }
      const topic = row => row.tidy?.family ?? row.id
      const singletons = new Set(groupBy(shown, topic).filter(rows => rows.length === 1).map(([row]) => row.id))
      return groupBy(shown, row => singletons.has(row.id) ? row.tidy?.textFamily ?? row.id : topic(row))
        .map(rows => {
          const first = rows[0]
          if (rows.length === 1) return renderEntry(first)
          const title = singletons.has(first.id) ? first.instruction
            : locale === 'en' ? first.tidy.labelEn : first.tidy.label
          const details = groupBy(rows, row => row.tidy.exact).map(duplicates => duplicates.length === 1
            ? renderEntry(duplicates[0], true) : drill('copies-' + duplicates[0].id,
              locale === 'en' ? 'Identical conditions' : '相同原文与条件', duplicates.map(row => renderEntry(row, true)),
              { meta: String(duplicates.length) }))
          return drill('group-' + first.id, title, details, { id: 'group-' + first.id,
            meta: [first.visibility === 'scoped' ? dict.scopeScoped : dict.scopeGlobal,
              first.scopeHash, first.environmentHash, String(rows.length)].filter(Boolean).join(' · ') })
        })
    }
    const lessonsPanel = tab === 'lessons' && view !== null ? h(React.Fragment, { key: 'lessons' }, [
      h('h2', { key: 'sec', className: 'mse-section-title mse-lessons-heading' }, [
        h('span', { key: 't', className: 'mse-inline' }, [
          dict.entriesSection,
          h('span', { key: 'count', className: 'mse-count' },
            filter.type || filter.status ? `${shown.length}/${entries.length}` : String(entries.length)),
        ]),
      ]),
      h('div', { key: 'f', className: 'mse-filters' }, [
          h(Choice, { key: 'type', label: dict.filterType, prefix: dict.filterType,
            value: filter.type, testId: 'filter-type',
            options: [{ id: '', label: dict.allOption },
              ...Object.entries(typeLabels).map(([id, label]) => ({ id, label }))],
            onChange: value => setFilter(current => ({ ...current, type: value })) }),
          h(Choice, { key: 'status', label: dict.filterStatus, prefix: dict.filterStatus,
            value: filter.status, testId: 'filter-status',
            options: [{ id: '', label: dict.allOption },
              ...[dict.statusActive, dict.statusSuperseded, statusLabels.pending, statusLabels.needs_revision]
                .map(label => ({ id: label, label }))],
            onChange: value => setFilter(current => ({ ...current, status: value })) }),
      ]),
      shown.length === 0 ? h('p', { key: 'ne', className: 'mse-empty' }, dict.noEntries)
        : renderFamilies(),
    ]) : null

    // ── 召回 ──────────────────────────────────────────────────────────────────────────────
    const recall = view?.recall ?? []
    const adaptivePolicies = view?.recallStrategy?.adaptive?.recent ?? []
    const blockerLabels = locale === 'en' ? {
      target_missing: 'Target record removed', target_retired: 'Target retired',
      target_version_stale: 'Target version changed', needs_revision: 'Target lesson needs revision',
      source_unadmitted: 'Source not admitted', replay_counterexample: 'Replay found a counterexample',
      replay_incomplete: 'Replay evidence is incomplete', legacy_v1: 'Legacy evidence is historical only',
      awaiting_independent_gains: 'Independent hits still needed',
      awaiting_independent_controls: 'Unrelated controls still needed',
    } : {
      target_missing: '目标记录已删除', target_retired: '目标已停用',
      target_version_stale: '目标版本已变化', needs_revision: '目标经验待修订',
      source_unadmitted: '来源未获许可', replay_counterexample: '回放发现反例',
      replay_incomplete: '回放证据不完整', legacy_v1: '旧版证据仅供历史查看',
      awaiting_independent_gains: '仍需独立命中',
      awaiting_independent_controls: '仍需无关对照',
    }
    const blockerLabel = code => blockerLabels[code] ?? (locale === 'en' ? 'Needs review' : '状态待核对')
    const adaptiveCandidateRow = policy => {
      const ready = policy.readiness ?? {}
      const legacy = ready.schema === 'v1'
      const budgetLabel = policy.budget?.unit === 'dsh-memory-estimated-tokens-v1'
        ? `${policy.budget.limit} ${dict.recallTokenEstimate}`
        : policy.budget?.unit === 'bytes' ? `${policy.budget.limit} B` : dict.adaptiveByteEvidence
      const modeText = policy.mode === 'approved' ? dict.adaptiveApproved
        : policy.mode === 'isolated' ? dict.adaptiveIsolated : dict.adaptiveObserving
      const remainingGain = legacy ? null : Math.max(0,
        (ready.requiredIndependentGains ?? 2) - (ready.independentGains ?? 0))
      const remainingControl = legacy ? null : Math.max(0,
        (ready.requiredIndependentControls ?? 2) - (ready.independentControls ?? 0))
      const blockers = Array.isArray(ready.blockers) ? ready.blockers : []
      const progress = legacy ? dict.adaptiveLegacy : [
        remainingGain > 0 ? (locale === 'en' ? `${remainingGain} more ${dict.adaptiveGain}`
          : `还差 ${remainingGain} 次${dict.adaptiveGain}`) : `${dict.adaptiveGain} ${ready.independentGains ?? 0}/2`,
        remainingControl > 0 ? (locale === 'en' ? `${remainingControl} more ${dict.adaptiveControl}`
          : `还差 ${remainingControl} 次${dict.adaptiveControl}`) : `${dict.adaptiveControl} ${ready.independentControls ?? 0}/2`,
      ].join(' · ')
      const primaryBlocker = blockers.find(code => !['awaiting_independent_gains',
        'awaiting_independent_controls', 'legacy_v1'].includes(code))
      const targetStatus = ready.targetStatus === 'needs_revision' ? dict.adaptiveTargetRevision
        : ready.targetStatus === 'retired' ? dict.adaptiveTargetRetired
          : ready.targetCurrent ? dict.adaptiveTargetCurrent : dict.adaptiveTargetChanged
      const replay = policy.replay ?? {}
      const source = ready.sourceAdmitted === true ? dict.adaptiveSourceYes
        : ready.sourceAdmitted === false ? dict.adaptiveSourceNo : dict.adaptiveSourceUnknown
      return drill(`adaptive-${policy.id}`, `${policy.entryId?.slice(4, 12) ?? '—'} · v${policy.version}`,
        definition('readiness', [
          [dict.adaptiveGain, legacy ? '—' : `${ready.independentGains ?? 0}/2`],
          [dict.adaptiveControl, legacy ? '—' : `${ready.independentControls ?? 0}/2`],
          [dict.adaptiveTarget, `${targetStatus} · v${ready.targetVersion ?? policy.version}`],
          [dict.adaptiveSource, source],
          [dict.adaptiveReplay, `${rsiReasonLabels[replay.reason] ?? replay.reason ?? '—'} · ${dict.rsiResultApproved}: `
            + `${replay.approved === true ? (locale === 'en' ? 'Yes' : '是') : (locale === 'en' ? 'No' : '否')} · `
            + `${locale === 'en' ? 'Hits' : '命中'} ${replay.candidate?.hits ?? 0} · `
            + `${locale === 'en' ? 'Misses' : '漏配'} ${replay.candidate?.misses ?? 0} · `
            + `${locale === 'en' ? 'Counterexamples' : '反例'} ${replay.regressions ?? 0} · `
            + `${locale === 'en' ? 'Incomplete' : '不完整'} ${replay.incomplete ?? 0}`],
          [dict.adaptiveBlockers, blockers.length === 0 ? '—' : blockers.map(blockerLabel).join('；')],
        ], { left: true }), { id: `adaptive-${policy.id}`, stackMeta: true, meta: [modeText, progress,
          budgetLabel,
          primaryBlocker ? blockerLabel(primaryBlocker)
            : ready.legacySuccessor ? dict.adaptiveSuccessor : null] })
    }
    const recallPanel = tab === 'recall' && view !== null ? h(React.Fragment, { key: 'recall' }, [
      h('h2', { key: 'rsi-sec', className: 'mse-section-title' }, [
        dict.adaptiveCandidates,
        h('span', { key: 'count', className: 'mse-count' }, String(adaptivePolicies.length)),
      ]),
      adaptivePolicies.length === 0 ? h('p', { key: 'adaptive-empty', className: 'mse-empty' }, dict.adaptiveNoCandidates)
        : adaptivePolicies.slice(0, 8).map(adaptiveCandidateRow),
      recall.length === 0 ? null : drill('recall-history',
        `${dict.recallSection} · ${recall.length}`,
        recall.map((item, index) => drill(`r-${item.at}-${index}`,
          `${dateText(item.at)} · ${dict.offeredVersions} ${item.offered.length}`,
          definition('d', item.offered.map(o => {
            const known = entries.find(entry => entry.id === o.id && entry.version === o.version)
            return [known ? `${dict.summaryLabel} v${o.version}` : `${dict.historicalEntry} v${o.version}`,
              (known === undefined ? o.id : `${summaryText(known.instruction)}｜${o.id}`)
                + (o.mode === 'guard' ? `｜${dict.modeGuard}` : '')
                + (o.mode === null ? `｜${dict.modeLegacy}` : '')]
          }).concat(item.tidyComparison ? [[locale === 'en' ? 'Text estimate for saved offers' : '原回执文字估算',
            locale === 'en' ? `${item.tidyComparison.offers} → ${item.tidyComparison.retained} lines`
              : `${item.tidyComparison.offers} 行 → ${item.tidyComparison.retained} 行`]] : []), { left: true }),
          { id: `r-${item.at}-${index}`,
            meta: [item.settled ? dict.settledYes : dict.settledNo,
              item.outcome === null ? dict.outcomeUnknown : (outcomeLabels[item.outcome] ?? item.outcome),
              item.budgetUnit === 'dsh-memory-estimated-tokens-v1'
                ? `${item.contextTokens} ${dict.recallTokenEstimate}` : `${item.bytes} B`] })), { id: 'recall-history' }),
      (view.recallStrategy?.adaptive?.decisions ?? []).length === 0 ? null
        : drill('rsi-decisions', `${dict.rsiPersisted} · ${view.recallStrategy.adaptive.decisions.length}`,
          view.recallStrategy.adaptive.decisions.slice(0, 8).map((item, index) => row(
            `rsi-decision-${index}`, resultLabels[item.result] ?? dict.rsiResultUnknown,
            `${rsiReasonLabels[item.reason] ?? (locale === 'en' ? 'Other decision' : '其他决定')} · `
              + `${item.policyId ? `${locale === 'en' ? 'Policy' : '策略'} ${item.policyId}` : (locale === 'en' ? 'No policy ID' : '无策略标识')} · `
              + `${item.entryId ? `${locale === 'en' ? 'Target' : '目标'} ${item.entryId}` : (locale === 'en' ? 'No target ID' : '无目标标识')}${Number.isSafeInteger(item.version) ? ` · v${item.version}` : ''}`,
            dateText(item.at), { top: true })), { id: 'rsi-decisions' }),
      (view.rsiDiagnostics?.recent ?? []).length === 0 ? null
        : drill('rsi-runtime', `${dict.rsiRuntime} · ${view.rsiDiagnostics.recent.length}`,
          view.rsiDiagnostics.recent.slice(0, 8).map((item, index) => row(
            `rsi-runtime-${index}`,
            `${stageLabels[item.stage] ?? dict.rsiStageSettled} · ${rsiReasonLabels[item.reason] ?? (locale === 'en' ? 'Other event' : '其他记录')}`,
            `${locale === 'en' ? 'Turn' : '回合'} ${item.turnHash}`
              + `${item.result ? ` · ${resultLabels[item.result] ?? dict.rsiResultUnknown}` : ''}`
              + `${item.outcome ? ` · ${outcomeLabels[item.outcome] ?? dict.outcomeUnknown}` : ''}`
              + `${item.policyId ? ` · ${locale === 'en' ? 'Policy' : '策略'} ${item.policyId}` : ''}`
              + `${item.entryId ? ` · ${locale === 'en' ? 'Target' : '目标'} ${item.entryId}` : ''}`
              + `${Number.isSafeInteger(item.version) ? ` · v${item.version}` : ''}`,
            dateText(item.at), { top: true })), { id: 'rsi-runtime' }),
    ]) : null

    // ── 任务 ──────────────────────────────────────────────────────────────────────────────
    const tasks = view?.tasks ?? []
    const tasksPanel = tab === 'tasks' && view !== null ? h(React.Fragment, { key: 'tasks' }, [
      h('h2', { key: 'sec', className: 'mse-section-title' }, dict.tasksSection),
      h('div', { key: 'm', className: 'stat-strip mse-metrics mse-metrics-2' }, [
        metric(dict.inFlightNow, String((view.inFlight ?? []).length)),
        metric(dict.unknownCostHeld, String((view.unknownCostHeld ?? []).length)),
      ]),
      h('div', { key: 'wait', className: 'mse-statline' }, [
        h('span', { key: 'l' }, dict.waitReasonLine),
        h('b', { key: 'v' }, waitLabels[view.daily?.waitReason ?? null] ?? view.daily?.waitReason ?? '—')]),
      tasks.length === 0 ? h('p', { key: 'nt', className: 'mse-empty' }, dict.noTasks)
        : tasks.map(item => drill(`t-${item.ticket}`,
          `${kindLabels[item.kind] ?? item.kind} · ${dateText(item.at)}`,
          h(React.Fragment, null, [
            definition('d', [
              [dict.requestLabel, String(item.ticket)],
              [dict.rawCode, terminalLabel(item.terminal) ?? dict.taskStatusRunning],
              item.nextStep ? [dict.nextStepLabel, nextLabels[item.nextStep] ?? item.nextStep] : null,
              Number.isSafeInteger(item.outputBytes) ? [dict.outputBytesLabel, `${item.outputBytes} B`] : null,
              item.finishKind ? [dict.finishKindLabel, String(item.finishKind)] : null,
              item.verdictCode ? [dict.verdictLabel, (item.verdictCode === 'generation_limit_no_text'
                || item.verdictCode === 'reasoning_space_exhausted')
                ? dict.reasoningSpace : String(item.verdictCode)] : null,
              item.sourceSessionId ? [locale === 'en' ? 'Source session' : '来源会话', String(item.sourceSessionId)] : null,
            ], { left: true }),
            // Retry stays exactly on the original audited interface, and only where it MEANS
            // something: never after a committed/saved success, never on an unknown cost.
            item.settled && item.usageUnknown !== true && item.terminal !== null
              && !OK_TERMINALS.has(item.terminal)
              ? h('div', { key: 'retry', className: 'mse-inline' }, [
                h(Button, { key: 'b', variant: 'outline', size: 'sm',
                  disabled: reading || shell.error !== null, onClick: () => auditedRetry(item.ticket) }, dict.auditedRetry),
                h('span', { key: 'cost', className: 'mse-unit' }, dict.auditedRetryHint),
              ]) : null,
          ]), { id: `t-${item.ticket}`, stackMeta: true,
            meta: [item.settled ? dict.taskStatusSettled : dict.taskStatusRunning,
              item.usageUnknown ? dict.unknownCostHeld
                : item.usageTotal !== null ? `${item.usageTotal} tok` : null,
              item.settled && item.terminal !== null
                ? (reasonLabels[item.terminal] ?? terminalLabel(item.terminal) ?? '') : null]
              .filter(label => label !== null && label !== '') })),
      drill('retry-guide', dict.retryGuide, h('p', { className: 'mse-hint' }, dict.tasksHint),
        { id: 'retry-guide' }),
    ]) : null

    // ── 活动 ─────────────────────────────────────────────────────────────────────────
    const activity = tab === 'activity' ? view?.activity ?? null : null
    const activityProjection = activity === null ? [] : projectActivityWeeks(activity, activityMode)
    const selectedActivityDate = activity?.days.some(day => day.date === activityDate)
      ? activityDate : activity?.todayDate ?? null
    const selectedActivityDay = activity?.days.find(day => day.date === selectedActivityDate) ?? null
    const selectedActivityPeriod = activityProjection.find(period =>
      period.sourceDays.some(day => day?.date === selectedActivityDate)) ?? null
    const selectedActivityCounts = activityMode === 'day' ? selectedActivityDay
      : activityMode === 'week' ? selectedActivityPeriod?.counts
        : selectedActivityPeriod?.cumulativeCounts
    const selectedActivitySummary = selectedActivityCounts === null || selectedActivityCounts === undefined
      ? '—' : activityMode === 'day'
        ? `${selectedActivityDate} · ${selectedActivityCounts.total} ${dict.activityEntries}`
        : activityMode === 'week'
          ? `${selectedActivityPeriod.start} — ${selectedActivityPeriod.end} · ${selectedActivityCounts.total} ${dict.activityEntries}`
          : `${dict.activityCumulativeThrough} ${selectedActivityPeriod.actualEnd ?? activity.todayDate} · ${selectedActivityCounts.total} ${dict.activityEntries}`
    const updateActivityMode = mode => {
      setActivityMode(mode)
      setActivityTooltip(null)
    }
    const onActivityModeKey = (event, index) => {
      let next = null
      if (event.key === 'ArrowRight') next = (index + 1) % ACTIVITY_MODES.length
      else if (event.key === 'ArrowLeft') next = (index + ACTIVITY_MODES.length - 1) % ACTIVITY_MODES.length
      else if (event.key === 'Home') next = 0
      else if (event.key === 'End') next = ACTIVITY_MODES.length - 1
      if (next === null) return
      event.preventDefault()
      updateActivityMode(ACTIVITY_MODES[next])
      activityTabRefs.current[next]?.focus()
    }
    const updateActivityColor = value => {
      if (value !== '' && !/^#[0-9a-f]{6}$/iu.test(value)) return
      const normalized = value.toLowerCase()
      setActivityColorState(normalized)
      writeActivityColor(normalized)
    }
    const activityPanel = activity === null ? null : (() => {
      const visibleDate = week => week.days.find(day => day !== null)
      const monthPositions = []
      let priorMonth = null
      activity.weeks.forEach((week, index) => {
        const first = visibleDate(week)
        const month = first?.date.slice(0, 7)
        if (first === undefined || month === priorMonth) return
        const label = new Date(`${first.date}T00:00:00.000Z`).toLocaleDateString(
          locale === 'en' ? 'en-US' : 'zh-CN', { timeZone: 'UTC', month: 'short' })
        monthPositions.push({ key: week.start, start: index + 1, label })
        priorMonth = month
      })
      const months = monthPositions.map((position, index) => h('span', { key: position.key,
        'data-short': monthPositions[index + 1]?.start - position.start < 3 ? true : undefined,
        className: index === monthPositions.length - 1 ? 'mse-activity-month-final' : undefined,
        style: { gridColumn: `${position.start} / ${monthPositions[index + 1]?.start
          ?? activity.weeks.length + 1}` } }, position.label))
      const showActivityTooltip = (day, weekIndex, source) => {
        const text = activityTooltipText(dict, activityMode, day)
        setActivityTooltip({ text, source, edge: weekIndex < 8 ? 'left'
          : weekIndex >= activity.weeks.length - 8 ? 'right' : 'middle',
        x: `${(weekIndex + 0.5) / activity.weeks.length * 100}%` })
      }
      const cells = activityProjection.map((week, weekIndex) => h('div', { key: week.start,
        className: 'mse-activity-week' }, week.days.map((day, index) => {
        if (day === null) return h('span', { key: `${week.start}-${index}`,
          className: 'mse-activity-empty', 'aria-hidden': true })
        const tooltipText = activityTooltipText(dict, activityMode, day)
        return h('button', { key: day.date, type: 'button', className: 'mse-activity-day',
          'data-activity-date': day.date, 'data-activity-mode': activityMode,
          'data-display-total': day.displayTotal, 'data-level': day.level,
          'aria-label': `${day.date}; ${tooltipText}`,
          'aria-pressed': day.date === selectedActivityDate,
          title: tooltipText,
          onClick: () => setActivityDate(day.date),
          onMouseEnter: () => showActivityTooltip(day, weekIndex, 'hover'),
          onFocus: () => showActivityTooltip(day, weekIndex, 'focus'),
          onBlur: () => setActivityTooltip(null) })
      })))
      const detail = selectedActivityCounts === null ? null : definition('activity-counts', [
        [dict.activityRule, String(selectedActivityCounts.rule ?? 0)],
        [dict.activityLesson, String(selectedActivityCounts.lesson ?? 0)],
        [dict.activityDigest, String(selectedActivityCounts.digest ?? 0)],
      ], { left: true })
      const summary = [
        [dict.activityToday, activity.today.total],
        [dict.activityWeek, activity.week.total],
        [dict.activityRetained, activity.retained],
      ].map(([label, value]) => h('div', { key: label, className: 'mse-activity-metric' }, [
        h('dt', { key: 'label' }, label),
        h('dd', { key: 'value', 'data-wide': value >= 100000 || undefined }, String(value)),
      ]))
      const tabs = ACTIVITY_MODES.map((mode, index) => {
        const label = mode === 'day' ? dict.activityDay
          : mode === 'week' ? dict.activityWeekMode : dict.activityTotal
        return h('button', { key: mode, id: `${idPrefix}-activity-${mode}-tab`, type: 'button', role: 'radio',
          'aria-checked': activityMode === mode, 'aria-controls': `${idPrefix}-activity-panel`,
          tabIndex: activityMode === mode ? 0 : -1, ref: node => { activityTabRefs.current[index] = node },
          onClick: () => updateActivityMode(mode), onKeyDown: event => onActivityModeKey(event, index) }, label)
      })
      return h(React.Fragment, null, [
        h('dl', { key: 'metrics', className: 'mse-activity-summary' }, summary),
        h('div', { key: 'header', className: 'mse-activity-header' }, [
          h('h2', { key: 'heading' }, dict.activityHeading),
          h(ActivityColors, { key: 'color', color: activityColor, onChange: updateActivityColor, dict }),
          h('div', { key: 'tabs', className: 'mse-seg mse-activity-tabs', role: 'radiogroup',
            'aria-label': dict.activityTitle }, tabs),
        ]),
        h('div', { key: 'chart-panel', id: `${idPrefix}-activity-panel`,
          className: 'mse-activity-chart-panel', role: 'group',
          'aria-labelledby': `${idPrefix}-activity-${activityMode}-tab`,
          style: { '--mse-activity-color': activityColor || 'var(--dsw-alias-brand-primary)' } }, [
          h('div', { key: 'chart', className: 'mse-activity-chart',
            style: { '--mse-activity-weeks': activity.weeks.length } }, [
            h('div', { key: 'stage', className: 'mse-activity-stage',
              onMouseLeave: () => setActivityTooltip(current => current?.source === 'hover' ? null : current) }, [
              activityTooltip === null ? null : h('div', { key: 'tooltip', className: 'mse-activity-tooltip',
                'data-edge': activityTooltip.edge, role: 'tooltip',
                style: { '--mse-activity-tooltip-x': activityTooltip.x } }, activityTooltip.text),
              h('div', { key: 'grid', className: 'mse-activity-grid', role: 'group',
                'aria-label': dict.activityChart }, cells),
            ]),
            h('div', { key: 'months', className: 'mse-activity-months', 'aria-hidden': true }, months),
            h('div', { key: 'scale', className: 'mse-activity-scale' }, [
              h('span', { key: 'window' }, dict.activityWindow),
              dict.activityLess,
              ...[0, 1, 2, 3, 4, 5].map(level => h('i', { key: level, 'data-level': level, 'aria-hidden': true })),
              dict.activityMore,
            ]),
          ]),
        ]),
        drill('activity-selection', selectedActivitySummary, detail, { id: 'activity-selection' }),
        drill('activity-details', dict.activityDetails, h(React.Fragment, null, [
          h('p', { key: 'policy', className: 'mse-activity-history' }, dict.activityHistoryNote),
          definition('activity-meta', [
            [dict.activityImported, String(activity.imported)],
            [dict.activityUnknown, String(activity.unknownCreatedAt)],
            [dict.activityFuture, String(activity.futureExcluded)],
            [dict.activityBeforeWindow, `${activity.beforeWindow.total} · ${dict.activityEntries}`],
          ], { left: true }),
        ]), { id: 'activity-details' }),
      ])
    })()

    // ── 学习状态 ────────────────────────────────────────────────────────────────────
    const usage = view?.usageAudit ?? null
    const corrections = view?.corrections ?? null
    const ignoredRecent = corrections?.ignoredRecent ?? []
    const recentDecisions = corrections?.recentDecisions ?? []
    const processedDays = view?.daily?.daysProcessed ?? []
    const sum = pick => usage?.byKind === undefined ? 0
      : Object.values(usage.byKind).reduce((total, bucket) => total + bucket[pick], 0)
    const workflow = view?.workflowChecks
    const workflowLabel = (zh, en) => locale === 'en' ? en : zh
    const workflowWeek = week => [
      workflowLabel('交付', 'Completed') + ` ${week.passed}/${week.opportunities}`,
      workflowLabel('失败', 'Failed') + ' ' + week.failed,
      workflowLabel('未提交', 'Unsubmitted') + ' ' + week.unsubmitted,
      ...(week.unknown ? [workflowLabel('待核实', 'Unverified') + ' ' + week.unknown] : []),
      workflowLabel('启用', 'Enabled') + ' ' + week.approved,
      workflowLabel('退回', 'Rolled back') + ' ' + week.rolledBack,
    ].join(' · ')
    const preflightSummary = !workflow
      || (!workflow.candidates.length && workflow.currentWeek.opportunities + workflow.previousWeek.opportunities === 0) ? null
      : drill('workflow-checks', workflowLabel('自动防错', 'Adaptive preflight'), [
        definition('workflow-weeks', [
          [workflowLabel('本周', 'This week'), workflowWeek(workflow.currentWeek)],
          [workflowLabel('上周', 'Last week'), workflowWeek(workflow.previousWeek)],
        ], { left: true }),
        ...workflow.candidates.map(candidate => drill(`workflow-${candidate.id}`,
          candidate.mode === 'legacy' ? `package.json · ${candidate.id}`
            : `package.json · v${candidate.generation} · ${candidate.id.slice(0, 6)}`,
          definition('workflow-replay', candidate.mode === 'legacy'
            ? [[workflowLabel('证据', 'Evidence'), workflowLabel('旧语法验证', 'Legacy syntax evidence')]] : [
            [workflowLabel('独立失败', 'Independent failures'), `${candidate.gains}/2`],
            [workflowLabel('交付对照', 'Completed controls'), `${candidate.controls}/2`],
            [workflowLabel('试用交付', 'Verified trial results'), `${candidate.verified}/2`],
            ...(candidate.rolledBackAt ? [[workflowLabel('退回', 'Rolled back'), candidate.reason === 'trial_incomplete'
              ? workflowLabel('试用证据不足', 'Insufficient trial evidence') : workflowLabel('实际结果失败', 'Task result failed')]] : []),
          ], { left: true }), { id: `workflow-${candidate.id}`, meta: candidate.mode === 'isolated'
            ? dict.adaptiveIsolated : candidate.mode === 'legacy' ? workflowLabel('历史', 'History')
              : !candidate.sourceAdmitted ? workflowLabel('来源待核对', 'Source unavailable')
                : candidate.mode === 'approved' ? dict.adaptiveApproved : candidate.mode === 'trial'
                  ? workflowLabel('试用中', 'Trial') : dict.adaptiveObserving })),
      ], { id: 'workflow-checks' })
    const improvementPanel = (() => {
      const loop = view?.improvement
      if (tab !== 'usage' || !loop) return null
      const l = workflowLabel
      const { proposal, receipts: r, digest: d, history, policy } = loop
      const label = l('改进方式', 'Improvement mode')
      const objectives = { digest_empty: 'Empty digest', digest_partial: 'Incomplete digest',
        attribution: 'Ambiguous failure', safe_features: 'Missing permitted signals', receipt: 'Missing receipt' }
      const actions = {
        compact_retry: 'Keep the same facts and budget. Request a shorter digest once.',
        replay_budget: 'Replay output limits offline and compare successful and incomplete digests.',
        isolate_turn: 'Replay one failure with its delivered method version.',
        replay_collision: 'Check that conflicting failures and versions remain unresolved.',
        replay_allowlist: 'Replay permitted feature combinations offline.',
        replay_refusal: 'Check rejected and missing features without relaxing admission.',
        pair_receipt: 'Cross-check each receipt against its version and check result offline.',
        replay_missing: 'Replay missing, cancelled and mismatched receipts offline.',
      }
      const verdict = {
        committed: l('已提交', 'Committed'), digest_empty: l('无正文', 'Empty'),
        digest_partial: l('未写完', 'Incomplete'), unknown: l('待核对', 'Unverified'),
      }
      const method = { initial: l('常规', 'Standard'), split: l('拆批', 'Split'), compact: l('精简重试', 'Short retry') }
      const count = (name, n) => name + ' ' + n
      const batch = loop.batchChoice
      const batchAdvice = batch && {
        ordinary: l('沿用整批，拆批依据不足。', 'Keep the full batch until there is more evidence.'),
        trial: l('整批多次截断，尝试分两次提交。', 'Repeated cuts warrant a split trial.'),
        mixed: l('上次仅一半成功，再观察一次。', 'Only one half succeeded. Check one more split.'),
        confirmed: l('上次两半都成功，可继续拆批。', 'Both halves succeeded. Keep splitting.'),
        watch: l('拆批仍有截断，等超过 32 条的普通日报成功后再试整批。', 'Splits still cut off. Wait for a successful regular digest above 32 items.'),
        reconsider: l('超过 32 条的普通日报已成功，下次试一次整批。', 'A larger digest succeeded. Try one full batch.'),
      }[batch.reason]
      const waiting = loop.status === 'paused' ? l('已暂停改进，保留历史记录。', 'Improvements paused. History retained.')
        : loop.status === 'blocked' ? l('方案有退步记录，等待复核。', 'Regression recorded. Awaiting review.')
          : l('还没有足够证据提出新目标。', 'Waiting for evidence of a new gap.')
      const summary = proposal ? l(proposal.title, objectives[proposal.target]) + ' · '
        + count(l('历史记录', 'Recorded gaps'), proposal.gaps) : waiting
      return h('section', { key: 'rsi', 'data-mse-improvement': loop.mode }, [
        h('h2', { key: 'title', className: 'mse-section-title' }, l('自我改进', 'Self-improvement')),
        h('div', { key: 'mode', className: 'mse-control-list' }, [
          row('mode', label, l('暂停后保留普通学习，停止提案、自动精简重试和新拆批。',
            'Pausing keeps regular learning on and stops proposals, short retries and new splits.'),
          h(Choice, { label, testId: 'improvement-mode', value: settings?.improvementMode ?? loop.mode,
            options: [{ id: 'adaptive', label: l('自适应', 'Auto') }, { id: 'fixed', label: l('固定', 'Fixed') },
              { id: 'paused', label: l('暂停', 'Paused') }], disabled: !canEdit,
            onChange: async value => { if (await mutateSettings({ improvementMode: value })) reloadStatus() } }),
          { className: 'mse-settings-value-row' }),
        ]),
        saveState?.kind === 'error' ? h('p', { key: 'error', role: 'alert' }, dict.settingsSaveFailed) : null,
        definition('objective', [
          [l('当前目标', 'Current goal'), summary],
          proposal && [l('建议做法', 'Proposal'), l(proposal.plan, actions[proposal.action])],
          loop.status !== 'paused' && view.daily?.backlog?.length > 0 && waitLabels[view.daily?.waitReason]
            && [l('上次等待', 'Last wait'), waitLabels[view.daily.waitReason]],
          loop.limits?.deferred > 0 && [l('暂缓重试', 'Retries on hold'), count(l('连续两次未改善，已暂缓', 'Held after two failed retries'), loop.limits.deferred)],
        ], { left: true }),
        drill('evidence', l('判断依据与回执', 'Evidence and receipts'), [
          definition('proof', [
            [l('策略', 'Policy'), l(policy.reason, loop.mode === 'fixed' ? 'Fixed priority. History retained.'
              : loop.mode === 'paused' ? 'Paused. History retained.' : policy.changed
                ? 'Priorities use verified outcomes and measured costs.' : 'No verified adjustment yet.')],
            ...(proposal && locale !== 'en' ? [['通过条件', proposal.check], ['反例', proposal.counterexample],
              ['还需核对', proposal.nextEvidence]] : []),
            batchAdvice && [l('日报拆批判断', 'Digest batch choice'), batchAdvice + ' ' +
              l('最近路线的普通日报截断 ', 'Regular digests on the latest route cut off ') +
              batch.failures + l(' 次，已提交 ', ', committed ') + batch.successes + l(' 次。', '.')],
            [l('日报请求', 'Digests'), [count(l('已结算', 'Settled'), d.attempts), count(l('截断', 'Cut'), d.truncated),
              count(l('无正文', 'Empty'), d.empty), count(l('拆批', 'Split'), d.split)].join(' · ')],
            loop.limits && [l('历史截断', 'Truncations'), [
              count(l('已用完次数', 'Exhausted'), loop.limits.exhausted),
              count(l('用量未知', 'Unpriced'), loop.limits.unknown)].join(' · ')],
            [l('原样重试', 'Identical retries'), count(l('提交', 'Committed'), d.repeatSuccess + ' / ' + d.repeats)],
            [l('精简重试', 'Short retries'), count(l('核实提交', 'Verified'), d.recovered + ' / ' + d.retries)],
            [l('日报用量', 'Digest usage'), d.cost.toLocaleString() + ' tokens · ' + count(l('用量未知', 'Unpriced'), d.unpriced)],
            [l('注入回执', 'Receipts'), [count(l('已结算', 'Settled'), r.settled), count(l('进行中', 'Live'), r.running),
              count(l('已排除', 'Excluded'), r.excluded), count(l('中断', 'Interrupted'), r.interrupted),
              count(l('待核对', 'Missing'), r.missing), count(l('旧记录缺依据', 'No surviving facts'), r.historical)].join(' · ')],
          ], { left: true }),
          h('p', { key: 'scope', className: 'mse-hint' }, l('按最近保留的最多 256 条日报回执统计。提交仅代表写入成功，离线建议不会自动执行。',
            'Up to 256 retained digest receipts. A commit confirms storage only. Offline proposals require a separate run.')),
          history.length ? definition('history', history.map(item => [dateText(item.at),
            [method[item.action], verdict[item.outcome], item.cost === null ? l('用量未知', 'Unpriced')
              : item.cost.toLocaleString() + ' tokens'].join(' · ')]), { left: true }) : null,
        ], { id: 'improvement-evidence' }),
      ])
    })()
    const usagePanel = tab === 'usage' && view !== null ? h(React.Fragment, { key: 'usage' }, [
      view.storage?.available === false ? null : LearningOverview({ view, dict, drill,
        openLessons: () => setTab('lessons') }),
      drill('method-lab', workflowLabel('自主实验', 'Autonomous experiments'),
        h(MethodLab, { key: 'experiments', control, locale }), { meta: 'RSI' }),
      improvementPanel,
      preflightSummary,
      h('h2', { key: 'sec', className: 'mse-section-title' }, dict.correctionsSection),
      corrections === null ? null : h('div', { key: 'm', className: 'stat-strip mse-metrics' }, [
          metric(dict.saved, String(corrections.saved)),
          metric(dict.pendingCorr, String(corrections.pending)),
          metric(dict.dispatchedCorr, String(corrections.dispatched)),
        ]),
      drill('corr-full', dict.correctionsFullTitle, h('p', { className: 'mse-detail-text' },
        dict.correctionsFull), { id: 'corr-full' }),
      ignoredRecent.length === 0 ? null
        : drill('corr-ignored', `${dict.ignoredReasons} · ${ignoredRecent.length}`,
          definition('ignored', ignoredRecent.map(item => [
            reasonLabels[item.reason] ?? item.reason, dateText(item.at),
          ]), { left: true }), { id: 'corr-ignored' }),
      recentDecisions.length === 0 ? null
        // Real React children: the decision <span>s must NEVER be interpolated into a
        // template string (that is the rc.3 [object Object] defect). The text prefix and the
        // separators are strings; every decision is an element child.
        : drill('corr-decisions', `${dict.correctionsDecision} · ${recentDecisions.length}`,
          h('p', { className: 'mse-hint' }, [
          ...recentDecisions.flatMap((row, rowIndex) => [
            ...(rowIndex === 0 ? [] : [' ｜ ']),
            ...row.decisions.flatMap((decision, decisionIndex) => [
              ...(decisionIndex === 0 ? [] : ['；']),
              h('span', {
                key: `${row.at}-${rowIndex}-${decision.basis ?? ''}-${decision.reason ?? ''}`,
                title: decision.basis ?? '' }, [
                decision.durability === 'durable' ? dict.corrDurable
                  : decision.durability === 'one_off' ? dict.corrOneOff : dict.corrUncertain,
                decision.scope === 'global' ? dict.corrGlobal
                  : decision.scope === 'project' ? dict.corrProject : dict.corrScopeUnknown,
                decision.result === 'saved' ? dict.corrSaved : dict.corrIgnored,
                decision.basis === null ? '' : basisText(decision.basis),
                decision.reason === null ? '' : (reasonLabels[decision.reason] ?? decision.reason),
                row.contextOmitted === null ? ''
                  : `${dict.corrContextOmitted}: ${contextOmittedText(row.contextOmitted)}`,
              ].filter(Boolean).join(locale === 'en' ? ' / ' : '/')),
            ]),
          ]),
        ]), { id: 'corr-decisions' }),
      view.collection === undefined ? null : drill('coll-scope', dict.collectionScopeTitle,
        definition('collection', [
          [dict.collectionWorkspaces, view.collection.workspaces ?? dict.collectionUnknown],
          [dict.collectionSkipped, view.collection.skipped.length === 0 ? dict.collectionNone
            : view.collection.skipped.map(r => `${reasonLabels[r.reason] ?? r.reason} × ${r.count}`).join(listSeparator)],
        ], { left: true }), { id: 'coll-scope' }),
      (view.revisions ?? []).length === 0 ? null
          // MSE18: the revision audit is LONG TEXT, not a numeric stat — it must not be shoved
          // into a 1/3-width metric card (the whole v1→停用·原因·日期 string became a giant wrapped
          // headline). Full-width ordinary information rows on the page's EXISTING styles: the
          // #short-id and v1→停用 at normal body size (mse-row-title), reason and time on the
          // second line in muted small text (mse-hint), kept in the existing disclosure.
          : drill('recent-revisions', `${dict.revisionsSection} · ${view.revisions.length}`,
            view.revisions.map(item => h('div', { key: `rv-${item.id}`, className: 'mse-row mse-row-stacked' },
              h('div', { key: 'm', className: 'mse-row-main' }, [
                h('div', { key: 't', className: 'mse-row-title' },
                  `#${item.id.slice(4, 12)} · v${item.version} → `
                  + `${item.status === 'retired' ? dict.revisionRetired : `v${item.currentVersion}`}`),
                h('p', { key: 'h', className: 'mse-hint' },
                  `${reasonLabels[item.reason] ?? item.reason ?? ''} · ${dateText(item.at)}`),
              ]))), { id: 'recent-revisions' }),
      h('h2', { key: 'sec2', className: 'mse-section-title' }, dict.dailyState),
      h('div', { key: 'daily', className: 'stat-strip mse-metrics mse-metrics-2' }, [
        metric(dict.lastDoneDay, view.daily?.lastDoneDay ?? '—'),
        metric(dict.backlogDays, String((view.daily?.backlog ?? []).length)),
      ]),
      dailyPartial.length === 0 ? null : row('daily-partial', dict.dailyPartialLine,
        `${dailyPartial.length}${locale === 'en' ? ' days' : ' 日'}`, null),
      (view.daily?.backlog ?? []).length === 0 && processedDays.length === 0 ? null
        : drill('daily-history', `${dict.daysProcessed} · ${processedDays.length}`,
          definition('daily-history-data', [
            [dict.backlogDays, (view.daily?.backlog ?? []).length === 0 ? dict.none
              : view.daily.backlog.join(listSeparator)],
            [dict.daysProcessed, processedDays.map(item => `${item.day} · ${item.status}`)
              .join(listSeparator) || dict.none],
            dailyPartial.length === 0 ? null : [dict.dailyPartialLine,
              dailyPartial.map(item => `${item.day} (${dict.dailyExcludedLine} ${item.excluded})`).join(listSeparator)],
          ], { left: true }), { id: 'daily-history' }),
      h('h2', { key: 'sec3', className: 'mse-section-title' }, dict.usageAuditSection),
      usage === null ? null : h('div', { key: 'm2', className: 'stat-strip mse-metrics' }, [
        metric(dict.usageCalls, String(sum('calls'))),
        metric(dict.usageTokens, String(sum('knownTokens'))),
        metric(dict.usageUnknownCost, String(sum('unknownCost'))),
      ]),
      usage === null ? null : drill('usage-kinds',
        `${dict.usageTotalRequests}: ${usage?.total ?? 0} / ${usage?.settled ?? 0}`,
        h('div', { className: 'mse-row-main' }, [
          definition('d', Object.entries(usage.byKind).map(([kind, bucket]) => [
            kindLabels[kind] ?? kind,
            `${dict.usageCalls} ${bucket.calls}｜${dict.usageTokens} ${bucket.knownTokens}`
            + `${bucket.unknownCost > 0 ? `｜${dict.usageUnknownCost} ${bucket.unknownCost}` : ''}`,
          ]), { left: true })]), { id: 'usage-kinds' }),
    ]) : null

    const tabs = h('div', { key: 'tabs', className: 'mse-tabs-host' },
      settingsTabNavigation(tab, setTab, dict, idPrefix))
    const body = tab === 'overview' ? overviewPanel : tab === 'lessons' ? lessonsPanel
      : tab === 'recall' ? recallPanel : tab === 'tasks' ? tasksPanel
        : tab === 'activity' ? activityPanel : usagePanel
    const statusText = shell.error !== null ? (view === null ? dict.statusUnreadable : dict.lastRead)
      : view === null ? dict.loading : effectiveStatus
    const storageNotice = view?.storage?.reason
      ? (storageReasonLabels[view.storage.reason] ?? dict.storageWarning) : null
    const subpage = page()
    return h('section', { ref: root, className: 'mse-details', lang: locale === 'en' ? 'en' : 'zh-CN', 'data-mse-details': 'page', 'data-mse-surface': surface }, [
      current ? null : h('div', { key: 'toolbar', className: 'mse-toolbar' }, [
        h('div', { key: 'heading', className: 'mse-heading' }, [
          h('div', { key: 'title', className: 'mse-heading-title' }, [
            h('h1', { key: 't' }, dict.settingsTitle),
            h('span', { key: 's', className: 'mse-status', 'data-unavailable': shell.error !== null,
              'aria-live': 'polite', title: statusText }, [
              h(StateDot, { key: 'd', state: view === null || shell.error !== null
                || learningOn === false || controlState.paused === true ? 'idle' : 'done' }),
              h('span', { key: 't' }, statusText),
            ]),
          ]),
          h(Button, { key: 'r', variant: 'ghost', size: 'sm', className: 'mse-heading-action',
            disabled: reading || controlState.status === 'updating', 'aria-busy': reading,
            onClick: reloadStatus }, dict.refresh),
        ]),
        tabs,
      ]),
      h('div', { key: tab, id: `${idPrefix}-pane-${tab}`, role: current ? 'region' : 'tabpanel', tabIndex: 0,
        'aria-labelledby': current ? undefined : `${idPrefix}-tab-${tab}`, 'aria-busy': reading, className: 'mse-pane' }, [
        shell.error ? h('p', { key: 'read-error', role: 'status', className: 'mse-panel-message mse-error' },
          shell.error) : null,
        !shell.error && storageNotice ? h('p', { key: 'storage-notice', className: 'mse-panel-message mse-notice' },
          storageNotice) : null,
        saveState?.kind === 'error' ? h('p', { key: 'save-error', role: 'alert', className: 'mse-panel-message mse-error' },
          saveState.detail) : null,
        subpage ?? body,
      ]),
    ])
  }

  // Plugin detail page: the SAME panel and read face — never a README pointer.
  function BundlePage(props) {
    return MsePanel({ ...props, initialTab: 'usage', surface: 'bundle' })
  }

  async function apply(ctx) {
    ctx.effect(() => ctx.locale.register(NS, { zh }), 'mse-learning: rebuild dictionaries')
    ctx.effect(() => {
      const style = document.createElement('style')
      style.dataset.plugin = BUNDLE
      style.textContent = STYLE
      document.head.append(style)
      return () => style.remove()
    }, 'mse-learning: rebuild styles')
    const unmount = await ctx.remote.$mount(STATUS_CONTRIB)
    ctx.effect(() => unmount, 'mse-learning: status remote')
    const unmountControl = await ctx.remote.$mount(CONTROL_CONTRIB)
    ctx.effect(() => unmountControl, 'mse-learning: control remote')
    // The pages bind only once the REAL namespace services are injected and callable.
    ctx.inject(['remote.mseRebuildStatus', 'remote.mseRebuildControl'], scope => {
      const call = (method, input) => scope.remote.mseRebuildStatus[method](input ?? {})
      const control = (method, input) => scope.remote.mseRebuildControl[method](input ?? {})
      const form = ctx.configForms.get(SETTINGS_ID)
      ctx.effect(() => ctx.configForms.whileServed([SETTINGS_ID], () => scope.slots.inject('settings.section',
        () => scope.slots.register({
          name: 'settings.section',
          id: SETTINGS_ID,
          order: 66,
          label: () => (scope.locale.getLocale().active === 'en' ? 'Self-evolution' : '自我进化'),
          locale: NS,
          inject: () => ({ call, control, form, locale: scope.locale.getLocale().active,
            hooks: { locale: ctx.locale } }),
        }, MsePanel))), 'mse-learning: settings section')
      scope.slots.inject('plugins.bundle.config', () => scope.slots.register({
        name: 'plugins.bundle.config',
        key: BUNDLE,
        locale: NS,
        inject: () => ({ call, control, form, locale: scope.locale.getLocale().active,
          hooks: { locale: ctx.locale } }),
      }, BundlePage))
    })
  }

  return {
    name: 'mse-learning-rebuild-client',
    inject: ['slots', 'locale', 'remote', 'configForms'],
    apply,
    __test: { NS, SETTINGS_ID, BUNDLE, TABS, STYLE, STATUS_CONTRIB, CONTROL_CONTRIB, zh,
      STATUS_ZH, TYPE_ZH, REASON_ZH, WAIT_ZH, en,
      row, definition, metric, Choice, settingsTabNavigation, callRemote,
      useFormSnapshot, projectActivityWeeks, activityTooltipText, MsePanel, BundlePage },
  }
} })
