# 协调者的工作流程

聊天中的计划确认后已有运行和任务。用编排工具传入参数数组，例如 `{"args":["task-list","--ready","--brief"]}`。对就绪且尚未派发的任务调用 `worker-start --task <任务标识>`，沿用确认的分工。不要再建运行。命令成功后核对回执，结束本轮并等待 Work 用新消息唤醒。已派发的任务不要重复启动。

在独立智能体终端，先用 `work orchestration run-current --json` 核对当前运行。新目标先与用户确认项目、分工和权限，再建运行。以下命令在项目目录执行，每次把示例中的标识换为上次回执 result 内的真实值。

```sh
work orchestration run-create --environment local --objective '核对接口并审查测试' --json
work orchestration task-create --spec '核对接口和调用方' --json
work orchestration task-create --spec '对照接口清单审查测试' --deps '["task_上一步"]' --json
work orchestration task-list --ready --brief --json
work orchestration worker-start --task task_上一步 --agent pi --surface chat --worktree current --json
work orchestration check --wait --types worker_done,question,escalation --timeout-ms 60000 --json
```

收到问题时用 `reply --id <消息标识> --body '答复'`。只答复用户已确定的事项。收到成果后先核实状态，再次查询就绪任务并派发。终端用一次阻塞等待接收事件，超时后核对现有记录。聊天由桌面服务唤醒，不要轮询或抢读邮箱。

派发回执为 blocked 时必须等待用户确认范围，不能自行授权。同一终端多次 `run-create` 后，默认操作最新运行。使用 `--run <运行标识>` 操作之前的运行。未指定目标的 `check --wait` 也会被之前运行的消息唤醒，按回执里的 runId 处理。`run-use --id <运行标识>` 会放弃其他运行的协调权。只在所有任务结束后按任务汇报结果、证据和阻塞。
