//! Closed vocabulary for live same-turn diagnostics. RegExp execution is delegated to the host.
pub const LABELS: &[(&str, &str)] = &[
    (r##"json_parse_error"##, r##"JSON parse syntax error"##),
    (
        r##"json_trailing_comma"##,
        r##"JSON trailing comma syntax error"##,
    ),
    (r##"syntax_error"##, r##"syntax error"##),
    (r##"missing_dependency"##, r##"missing dependency import"##),
    (r##"permission_error"##, r##"permission denied access"##),
    (r##"test_failure"##, r##"test assertion failure"##),
    (r##"type_error"##, r##"type error"##),
    (r##"network_error"##, r##"network connection error"##),
    (r##"tool_timeout"##, r##"tool timeout"##),
    (r##"tool_error"##, r##"tool execution error"##),
    (r##"nonzero_exit"##, r##"nonzero exit"##),
];
pub const PATTERNS: &[(&str, &str)] = &[
    (r##"json_trailing_comma"##, r##"trailing comma|尾逗号"##),
    (
        r##"json_parse_error"##,
        r##"json(?:decode)?error|json\.parse|json\.loads|json.{0,24}(?:语法|解析).{0,12}(?:错|失败)|(?:语法|解析).{0,12}(?:错|失败).{0,24}json"##,
    ),
    (
        r##"missing_dependency"##,
        r##"module not found|cannot find module|no module named|importerror|找不到模块|缺少依赖"##,
    ),
    (
        r##"permission_error"##,
        r##"permission denied|eacces|eperm|not permitted|权限不足|无权访问"##,
    ),
    (
        r##"test_failure"##,
        r##"assertionerror|assertion failed|tests? failed|test failure|测试断言失败|测试失败"##,
    ),
    (
        r##"type_error"##,
        r##"typeerror|typescript.{0,16}(?:error|failed)|类型错误|类型检查失败"##,
    ),
    (
        r##"network_error"##,
        r##"econnrefused|enotfound|network.{0,16}(?:error|unreachable)|连接被拒绝|网络错误"##,
    ),
    (
        r##"syntax_error"##,
        r##"syntaxerror|syntax error|unexpected token|语法错误"##,
    ),
];
pub const OPERATIONS: &[(&str, &str, &str, &[&str])] = &[
    (
        r##"python-json-loader-v1"##,
        r##"json_check"##,
        r##"JSON validation parse check"##,
        &[r##"json"##, r##"jsonl"##],
    ),
    (
        r##"node-test-runner-spec-v1"##,
        r##"test_stage"##,
        r##"suite validation stage"##,
        &[r##"test"##],
    ),
    (
        r##"pytest-summary-v1"##,
        r##"test_stage"##,
        r##"suite validation stage"##,
        &[r##"test"##],
    ),
    (
        r##"typescript-noemit-v1"##,
        r##"typecheck"##,
        r##"TypeScript type check"##,
        &[r##"optypecheck"##, r##"typecheck"##],
    ),
    (
        r##"python-receipt-contract-v1"##,
        r##"receipt_check"##,
        r##"receipt contract validation"##,
        &[r##"acceptance"##, r##"record"##, r##"receipt"##],
    ),
];
pub const TOPICS: &[(&str, &str, &str, &str)] = &[
    (
        r##"gradient"##,
        r##"渐变|\bgradients?\b"##,
        r##"\b(?:repeating-)?(?:linear|radial|conic)-gradient\s*\(|\bbg-(?:gradient-|linear-|radial\b|conic\b)|\bvar\(\s*--[\w-]{0,64}gradient\b"##,
        r##"界面配色 背景渐变 按钮渐变 CSS gradient palette"##,
    ),
    (
        r##"color"##,
        r##"配色|颜色|色板|主题色|\b(?:palette|colou?rs?|theme colors?)\b"##,
        r##"\b(?:color|background(?:-color)?|border-color|fill|stroke)\s*:|\b(?:bg|text|border)-(?:primary|secondary|[a-z]+-\d{2,3})\b"##,
        r##"界面配色 颜色 主题色 背景颜色 color palette"##,
    ),
    (
        r##"layout"##,
        r##"布局|对齐|间距|\b(?:layout|alignment|spacing)\b"##,
        r##"\b(?:display|grid-template(?:-columns)?|align-items|justify-content|gap|padding|margin)\s*:|\b(?:grid-cols|justify|items|gap)-[a-z0-9]"##,
        r##"界面布局 对齐 间距 排列 layout alignment spacing"##,
    ),
    (
        r##"typography"##,
        r##"字体|字号|行距|排版|\b(?:typography|font size)\b"##,
        r##"\b(?:font(?:-family|-size|-weight)?|line-height|letter-spacing)\s*:|\btext-(?:xs|sm|base|lg|xl|\dxl)\b"##,
        r##"界面字体 字号 排版 行距 typography font size"##,
    ),
    (
        r##"motion"##,
        r##"动画|动效|过渡|\b(?:animations?|transitions?|motion)\b"##,
        r##"\b(?:animation|transition)(?:-[a-z-]+)?\s*:|\b(?:animate|transition|duration)-[a-z0-9]"##,
        r##"界面动画 动效 过渡 animation transition motion"##,
    ),
    (
        r##"project_configuration"##,
        r##"配置文件|项目配置|构建配置|依赖设置|\b(?:project config|build config|configuration files?)\b"##,
        r##""##,
        r##"编辑项目配置 配置文件 参数 构建设置 project configuration"##,
    ),
];
