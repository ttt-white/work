# 恢复和清理

先用 `work orchestration worker-show --dispatch <派发标识> --json` 核实状态，必要时用 `worker-read --dispatch <派发标识>` 查看输出。没有确认结果时不能推断成功，也不能盲目重派。网络或进程异常时先用 `request-show --request <请求标识>` 查询回执，确需重放时在原命令上添加 `--retry-request <原请求标识>`，保留参数不变。

仅在确认失败后考虑 `worker-start --task <任务标识> --retry-of <原派发标识>`。已取消的工作和连续启动失败后的暂停需要用户确认。默认闲置两分钟后自动释放工作者。`worker-keep-open --dispatch <派发标识>` 保留会话，`worker-release --dispatch <派发标识>` 提前释放已结束的会话，均不会删除 Git 工作树。
