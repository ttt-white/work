# 并行安排

将独立的只读检查放在同一次运行内。不同任务使用不同的任务标识。先派发全部独立任务，再等待结果。默认最多同时执行 4 项。

```sh
work orchestration worker-start --agent pi --surface chat --spec '核对接口契约' --worktree current --json
work orchestration worker-start --agent codex --surface chat --spec '检查测试遗漏' --worktree current --json
work orchestration worker-list --json
```

若需汇合，在 `task-create` 时用 `--deps '["task_A","task_B"]'` 指定前置任务。等待两项均成功后再派发。并行编辑应先征得用户同意，使用 `--worktree new-child --name <名称>` 创建独立工作树。不要自动合并、发布或删除工作树。
