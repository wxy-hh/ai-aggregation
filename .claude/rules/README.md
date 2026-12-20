# 规则 (Rules)

## 目录结构

```
rules/
├── README.md          # 本文件
├── git-workflow.md    # Git 工作流（提交与推送边界）
├── nextjs.md          # Next.js 约定
├── security.md        # 安全指南
└── ui.md              # UI 约定
```

- **是否自动注入取决于宿主**：不假设所有宿主都会自动加载本目录；宿主未自动注入时，按改动领域显式读取对应规则文件。
- **有 paths 限定的 Rule**：只约束该路径下的文件（如 `nextjs.md`、`ui.md`、`security.md`）。
- **框架/栈规则**：按需自建（如 `.claude/rules/<stack>.md`）。
