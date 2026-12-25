---
inclusion: manual
---

# Steering 规则说明

> 本目录由 `.claude/rules/` 迁移而来，`paths` 限定已转换为 Kiro 的 `inclusion: fileMatch`。

## 目录结构

```
.kiro/steering/
├── README.md          # 本文件（manual）
├── product.md         # 产品概述（always，Kiro 基础文件）
├── tech.md            # 技术栈（always，Kiro 基础文件）
├── structure.md       # 项目结构（always，Kiro 基础文件）
├── git-workflow.md    # Git 工作流（always）
├── nextjs.md          # Next.js 约定（fileMatch）
├── security.md        # 安全指南（fileMatch）
└── ui.md              # UI 约定（fileMatch）
```

- **inclusion: always**：每次交互都加载，用于全局标准。
- **inclusion: fileMatch**：仅当操作的文件匹配 `fileMatchPattern` 时加载，节省上下文。
- **inclusion: manual**：仅当在对话中用 `#文件名` 引用时加载。
- **inclusion: auto**：根据 `description` 自动判断加载时机。
