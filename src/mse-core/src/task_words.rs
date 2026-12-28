//! One vocabulary for extraction, proposal and stored policy validation.
pub const OPS: &[&str] = &[
    "deploy", "test", "export", "sort", "convert", "validate", "filter", "query", "dedup",
    "format", "retry", "merge",
];
pub const ACTIONS: &[(&str, &[&str])] = &[
    ("opbuild", &["构建", "编译", "build", "compile"]),
    ("opcheck", &["检查", "核对", "确认", "check", "inspect"]),
    (
        "opchoose",
        &[
            "谁为准",
            "哪个为准",
            "谁来决定",
            "该取谁",
            "如何确定",
            "which is authoritative",
            "who to trust",
        ],
    ),
    (
        "opdebug",
        &[
            "排查",
            "调试",
            "定位原因",
            "分析原因",
            "如何定位",
            "debug",
            "troubleshoot",
            "diagnose",
        ],
    ),
    (
        "oprepair",
        &[
            "修复",
            "解决",
            "怎么办",
            "怎么处理",
            "如何处理",
            "fix",
            "repair",
        ],
    ),
    ("opcreate", &["创建", "生成", "create", "generate"]),
    (
        "opedit",
        &["修改", "编辑", "更新", "调整", "edit", "modify", "update"],
    ),
    ("opread", &["读取", "解析", "查看", "read", "parse"]),
    ("opwrite", &["写入", "保存", "write", "save"]),
    ("oprun", &["运行", "执行", "run", "execute"]),
    (
        "optypecheck",
        &["类型检查", "类型校验", "typecheck", "type-check"],
    ),
];
pub const GENERIC: &[&str] = &[
    "null", "empty", "error", "log", "value", "result", "problem",
];

pub const TOPICS: &[(&str, &[&str])] = &[
    (
        "acceptance",
        &["验收", "验收单", "验收表", "交付验收", "acceptance"],
    ),
    ("handover", &["交班", "交接", "handover"]),
    ("plugin", &["插件", "plugin"]),
    (
        "record",
        &[
            "凭条",
            "单据",
            "记录",
            "表单",
            "验收单",
            "receipt",
            "record",
            "form",
        ],
    ),
];
pub const ANCHORS: &[&str] = &[
    "acceptance",
    "handover",
    "plugin",
    "record",
    "json",
    "jsonl",
    "yaml",
    "xml",
    "toml",
    "csv",
    "tsv",
    "excel",
    "test",
    "doc",
    "api",
    "path",
    "table",
    "config",
    "cache",
    "permission",
    "backup",
    "deploy",
    "index",
    "encoding",
    "naming",
    "layout",
    "chart",
    "color",
    "stats",
    "user",
];
pub const REFUSAL: &str = r"不|没有|没用|无需|无须|未(?:使用|包含|选择|启用)|排除|禁止|避免|并非|撤销|作废|忘记|取消|撤回|\b(?:not|never|no|without|exclud(?:e|ed|ing)|except|avoid|revoke[sd]?|forget|don['’]t)\b";
pub const SPECIAL: &str = r"[别无非]";
pub const REFUSED_WORD: &str = r"^(?:别(?:用|再|让|做)?|无|无意|非)$";
pub const CLAUSE: &str = r"[。！？；.!?;]|[，,]\s*(?=(?:只(?:看|用|需|考虑)|改(?:用|查|看)|应(?:当|该|核对)|(?:instead|only)\b|不要|无需|不需要))";
pub const REFERENCE: &str = r"(?:这个|这一|此(?:项|事|次|处)?|上面|此前|之前|刚才|继续|同一|这件事|它|这些|那件事|上述|前面|\b(?:this|that|it|same|continue|above|earlier|previous)\b)";
pub const CLOSED: &str = r"(?:话题|主题|任务|事项).{0,24}(?:到此为止|就此结束|结束了?|不再讨论|不再处理|不再继续)|(?:到此为止|就此结束|结束了?|不再讨论|不再处理|不再继续).{0,24}(?:话题|主题|任务|事项)|\b(?:topic|task)\b.{0,24}\b(?:done|closed|over|finished|ended)\b";
pub const SENTENCE: &str = r"[。！？；.!?;\n]+";
pub const BREAK: &str = r"[，,]\s*(?=(?:上一轮|上轮|前一轮|之前|此前|刚才|旧(?:的)?|现在|换到|改到|切到|转到|the previous|earlier))";
pub const CLEAN: &[&str] = &[
    r"\x60{3}[\s\S]*?\x60{3}",
    r"\x60[^\x60\n]*\x60",
    r##"[「『“"'][^」』”"']{0,512}[」』”"']"##,
];
pub const LOG: &str =
    r"^\s*(?:\[[0-9]{2,4}[-:][0-9]|(?:WARN|ERROR|INFO|DEBUG|FATAL)\b|Traceback\b|at [\w.$]+ ?\()";
pub const RPC: &[&str] = &[
    r"\[[^\]]{0,96}\b(?:rpc|request|ticket|trace|call|turn|session|task|job)(?:[-_ ]?(?:id|key|marker))?\s*[:=#]\s*[\w.-]{4,}[^\]]*\]",
    r"\b(?:rpc|request|ticket|trace|call|turn|session|task|job)(?:[-_ ]?(?:id|key|marker))?\s*[:=#]\s*[\w.-]{4,}",
    r"\b(?:rpc|req|ticket|tkt|trace|call|turn|run|job|task)[-_][a-z0-9][a-z0-9._-]{3,}\b",
    r"\b[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\b",
    r"\b[0-9a-f]{20,}\b",
];
