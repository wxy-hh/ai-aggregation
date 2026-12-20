# 分诊标签词典 (Triage Labels)

工程技能统一使用以下五个规范化状态角色。本表将其映射为本项目问题跟踪器中实际使用的标签字符串：

| 规范角色名 | 本仓库实际标签 | 含义 |
| --- | --- | --- |
| `needs-triage` | `needs-triage` | 待维护者评估分诊 |
| `needs-info` | `needs-info` | 等待提交者补充信息 |
| `ready-for-agent` | `ready-for-agent` | 规格已明确，可交由 Agent 异步实现 |
| `ready-for-human` | `ready-for-human` | 需由人类工程师处理 |
| `wontfix` | `wontfix` | 确认不予处理 |

当技能提示执行某角色操作（例如标记为可由 Agent 处理）时，始终使用右侧列对应的实际标签；如需适配既有仓库标签体系，直接修改右列映射即可。
