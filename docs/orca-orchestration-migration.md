# Work CLI 与智能体编排

从 Releases 下载对应平台的 CLI，解压后将 work（Windows 为 work.exe）加入 PATH。先打开同一用户下的 Work 桌面应用和目标项目，再运行：

    work orchestration --help
    work skills --help

也可以在聊天中输入 /orchestration 或 /编排，审阅计划、项目、智能体和权限后确认执行。在对话面板查看进度、答复问题和审批操作。CLI 与桌面端共享本机运行记录，退出桌面端后无法继续派发。

    work orchestration run-list --help
    work orchestration task-list --help
    work orchestration inbox --help
    work orchestration reply --help

以当前安装版本的 --help 为准。智能体和模型账号由各自服务商提供。
