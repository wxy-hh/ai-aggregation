# 领域文档约定 (Domain Docs)

规定工程技能在探索代码库前如何阅读与消费本项目的领域文档。

## 探索前必读

- **`GLOSSARY.md`**：仓库根目录统一术语词典（单上下文项目）。
- **`GLOSSARY-MAP.md`**：若根目录存在该文件（多上下文大型项目），按其指向读取与当前议题相关的上下文 `GLOSSARY.md`。
- **`CONTEXT.md`**：跨特性稳定架构背景与模块边界（按需读取）。
- **`docs/adr/<NNNN>-<slug>.md`**：涉及待修改区域的架构决策记录；多上下文仓库同步检查 `src/<context>/docs/adr/`。

若上述文件尚未建立，**静默继续，不要报错也不要建议提前空建**。`/domain-modeling`（通过 `/grill-with-docs` 或 `/improve-codebase-architecture` 触发）会在术语或架构决策真正落地时按需创建与维护它们。

## 目录结构

**单上下文仓库（绝大多数项目默认）**：

```text
/
├── GLOSSARY.md
├── CONTEXT.md                 （按需创建）
├── docs/adr/
│   ├── 0001-domain-model.md
│   └── 0002-storage-choice.md
└── src/
```

**多上下文仓库（根目录存在 `GLOSSARY-MAP.md`）**：

```text
/
├── GLOSSARY-MAP.md
├── docs/adr/                  ← 全局跨上下文决策
└── src/
    ├── ordering/
    │   ├── GLOSSARY.md
    │   └── docs/adr/          ← 上下文局部决策
    └── billing/
        ├── GLOSSARY.md
        └── docs/adr/
```

## 严格使用术语词典词汇

在工单标题、重构方案、测试命名或代码注释中提及领域概念时，必须严格使用 `GLOSSARY.md` 中定义的规范术语，禁止自行飘移为近似同义词。若发现缺失关键概念，说明要么正在引入非项目共识的新词（应重新审视），要么存在真实领域空白（交由 `/domain-modeling` 补齐）。

## 显式标出 ADR 冲突

如果新方案或改动与既有 ADR 冲突，严禁静默覆盖，必须显式标出并说明重开依据：

> _与既有 ADR-0007 冲突，建议重开讨论的依据是……_
