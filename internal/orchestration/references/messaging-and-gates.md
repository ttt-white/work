# 消息和决策

用 `work orchestration inbox --pending-questions --json` 查看待答复的问题。用 `check --peek` 查看未读消息。工作者在终端使用 `ask --question '要核对哪个版本？' --wait`，在聊天中用工具 `ask --question '要核对哪个版本？'` 后结束本轮。

协调者用 `reply --id <消息标识> --body '只核对当前版本'` 答复。要补充证据，用 `send --to dispatch:<派发标识> --subject '复核' --body '再核对边界情况'`，已完成的工作者可由原协调者续接。任务开始前可用 `gate-create --task <任务标识> --question '请选择目标版本' --options '["当前版","上一版"]'` 等待决定。扩大权限和工具原生审批由用户处理。
