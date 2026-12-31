import { useState, type ReactNode } from 'react';
import { ArrowDown, BookOpen, ChevronDown, ShieldCheck } from 'lucide-react';
import { Button } from '@/chat/ui/button';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/chat/ui/collapsible';
import { ToggleGroup, ToggleGroupItem } from '@/chat/ui/toggle-group';
import { cn } from '@/lib/class-names';
import { pageCard } from '../../../shared/components/page-layout';

type Step = [title: string, instructions: ReactNode];

const sharing: Step[] = [
  [
    '在两台电脑上打开 Work',
    '客户端安装同一版本的桌面版 Work，进入「设置 → 远程主机」。Windows 主机可仅安装后台程序：在 Mac 点「添加主机 → Windows 无界面主机」，复制 PowerShell 命令到 Windows，核对指纹后把授权链接带回 Mac，即可配置登录自启。使用桌面版主机时，存放项目的电脑是主机，另一台是客户端。先在主机打开目标项目，确认 Git、终端和需要的 AI 工具可用。',
  ],
  [
    '在主机的「此电脑」选择连接方式',
    <dl key="modes" className="bg-muted/50 grid gap-2 rounded-lg px-3 py-2.5 @md:grid-cols-[auto_1fr] @md:gap-x-4">
      <dt className="text-foreground font-medium">仅局域网</dt>
      <dd>两台电脑能通过内网互访时选此项。保留默认端口 TCP 48438 即可，无需中继。</dd>
      <dt className="text-foreground font-medium">公网加密中继</dt>
      <dd>公司和家里不在同一网络时选此项。两端主动连接已部署的 work-relay，无需 VPN 或路由器端口映射。</dd>
      <dt className="text-foreground font-medium">自动选择</dt>
      <dd>经常切换网络时选此项。同时配置局域网端口和中继，优先直连，失败后尝试中继。</dd>
    </dl>,
  ],
  [
    '使用中继时，只在主机填写中继信息',
    <span key="relay">
      向中继管理员获取服务器地址和中继密钥。地址填域名或 IP 加端口，例如 <code>relay.example.com</code> 或{' '}
      <code>203.0.113.10:443</code>。使用自签名证书时，核实并填写 64 位 SHA-256
      服务器证书指纹。系统信任的证书通常可留空。不要把中继密钥发给客户端。
    </span>,
  ],
  [
    '开启「允许远程连接」',
    '已开启时，修改设置后点「应用并重连」。看到「局域网共享」或「中继已连接」后再配对。能同时操作两台电脑，选「即时配对」。需要分两次操作，选「异地配对」。',
  ],
];

const instant: Step[] = [
  [
    '主机 · 生成一次性链接',
    '确认「此电脑」已开启共享，点「生成配对链接」并复制完整链接。通过私密渠道传到客户端。链接仅可使用一次，10 分钟内有效。',
  ],
  [
    '客户端 · 添加主机',
    '无需开启「允许远程连接」。在「远程服务器」点「添加主机」，把链接粘贴到「配对链接或异地授权」。服务器名称可留空。点「添加主机」后保持弹窗打开，查看下方的设备指纹。',
  ],
  [
    '主机 · 核对客户端身份',
    '在「确认配对」弹窗中逐组核对客户端显示的设备指纹。若已关闭弹窗，点「审核请求」。只有指纹一致且是自己的设备，才点「允许连接」，否则点「拒绝」。',
  ],
  [
    '客户端 · 打开远程项目',
    '在「远程服务器」找到主机。出现「局域网直连」或「加密中继」及延迟后，点「打开」。远程项目会在独立窗口中打开，本地窗口保留。',
  ],
];

const asynchronous: Step[] = [
  [
    '客户端 · 先生成申请',
    '无法同时操作两台电脑时，先在客户端的「远程服务器」点「生成异地申请」。复制申请，另行记下设备指纹。请在生成申请后的 24 小时内完成首次连接。',
  ],
  [
    '主机 · 导入并核对申请',
    '在存放项目的电脑上开启共享。跨网络时请先确认「中继已连接」。点「导入申请」，粘贴申请，点「查看申请」。对照之前记下的客户端名称和设备指纹。',
  ],
  [
    '主机 · 将授权带回客户端',
    '核对一致后点「确认授权」。复制新生成的授权，通过私密渠道带回原来的客户端。保持主机联网、唤醒并运行 Work。',
  ],
  [
    '原客户端 · 使用授权连接',
    '点「添加主机」，粘贴主机返回的授权，点「添加主机」。看到连接方式和延迟后点「打开」。不要再次生成申请，重新生成或「撤销申请」会使旧授权无法导入。',
  ],
];

function MobileSteps({ entry }: { entry: string }) {
  const steps: Step[] = [
    [
      '电脑 · 确认中继已连接',
      '在「此电脑」选择「公网加密中继」或「自动选择」。手机浏览器通过中继连接，不能使用仅局域网链接。先确认同一服务器已部署 Work 手机网页，并显示「中继已连接」。',
    ],
    [
      '手机 · 扫码或粘贴链接',
      <div key="phone-entry" className="space-y-1.5">
        <p>
          点「生成配对链接」，用手机系统相机扫描二维码，在 Safari 或 Chrome
          中打开。点二维码可以放大。如果电脑端只有链接，在手机浏览器打开下方地址，点「粘贴配对链接」，粘贴完整链接后点「查看主机」。一次性链接
          10 分钟内有效。
        </p>
        <code className="bg-muted text-foreground block rounded-md px-2.5 py-1.5 break-all select-text">
          {entry || 'https://中继主机:9443/mobile/'}
        </code>
        <p>请先核对网址和 HTTPS 证书。手机无需填写中继密钥。此网页要求服务器开放 TCP 9443，电脑中继仍使用 443。</p>
      </div>,
    ],
    [
      '两端 · 核对设备指纹',
      '在手机上核对主机名称、地址和主机指纹，点「请求连接」。在电脑的「确认配对」或「审核请求」中核对手机显示的指纹，一致后才点「允许连接」。不要向他人转发二维码或截图。',
    ],
    [
      '异地 · 不方便同时操作时',
      '先在手机点「生成异地申请」，将申请带到电脑，点「导入申请」并核对指纹。把电脑生成的授权带回原手机和同一浏览器，粘贴或扫码，在申请生成后 24 小时内完成首次连接。',
    ],
    [
      '使用 · 打开工作区和恢复任务',
      '点已配对电脑，选择项目。底部可切换 AI 对话、文件、Git 和终端。回到同一浏览器可找回主机保留的任务。请保持电脑唤醒并运行 Work。请勿使用无痕模式或聊天软件的内置浏览器。清除网站数据或更换浏览器后，需要重新配对并在电脑上撤销旧设备。',
    ],
  ];
  return <Steps steps={steps} />;
}

const questions = [
  [
    '手机网页无法打开、无法扫码或连接失败',
    '确认 9443 端口已放行，网页使用可信的 HTTPS 地址，手机与主机使用同一中继。没有相机权限时，可从相册选择二维码或粘贴链接。若手机显示已离线，先确认主机未休眠、Work 仍在运行且授权未撤销。',
  ],
  [
    '无法生成链接或局域网连不上',
    '先开启共享，保存待应用的设置，确认主机已显示局域网地址或中继已连接。局域网需要设备能互访，检查访客网络隔离、主机防火墙和端口占用。跨网络请在主机配置中继后重新配对。',
  ],
  [
    '中继未连接，或提示证书指纹不符',
    '核对服务器地址、端口和密钥，确认两台电脑都能通过 WSS 访问中继。若证书指纹变化，先向管理员核实证书和有效期。确认更换后，在主机更新指纹、重新输入密钥并重新配对。不要跳过验证。',
  ],
  [
    '链接过期或授权与申请不匹配',
    '检查两端系统时间和链接是否完整。即时链接过期、已使用或已撤销时，在主机重新生成。异地授权只适用于发起申请的设备。若申请已失效，请从客户端重新申请并在主机重新授权。',
  ],
  [
    '主机离线，如何接回终端和 AI 任务？',
    '确认主机已登录、联网、未休眠，且 Work 仍在运行。等待自动重连，或点「重连并打开」，切回原项目。客户端断网时任务可在主机继续运行。写入结果不确定时，先核对文件、Git 或终端状态再重试。退出主机 Work 后无法恢复原进程。',
  ],
  [
    '怎样停止共享或取消某台设备的访问？',
    '在主机的「已授权设备」点「撤销授权」，会断开该设备并停止它的远程任务。关闭「允许远程连接」会停止所有远程任务，但保留授权。客户端的「移除主机」只清除本机连接记录。',
  ],
];

function Steps({ steps }: { steps: Step[] }) {
  return (
    <ol className="space-y-3.5">
      {steps.map(([title, instructions], index) => (
        <li key={title} className="flex items-start gap-3">
          <span
            aria-hidden="true"
            className="bg-muted text-foreground flex size-5 shrink-0 items-center justify-center rounded-full text-[11px] font-semibold"
          >
            {index + 1}
          </span>
          <div className="min-w-0 flex-1 space-y-1">
            <h4 className="text-foreground text-[13px] font-medium">{title}</h4>
            <div className="text-muted-foreground">{instructions}</div>
          </div>
        </li>
      ))}
    </ol>
  );
}

function Troubleshooting() {
  return (
    <div className="space-y-3">
      <div className="space-y-1">
        <h4 className="text-foreground text-[13px] font-medium">确认正在使用主机上的项目</h4>
        <p className="text-muted-foreground">
          在客户端点「打开」，核对独立窗口底栏的主机名、连接方式和延迟。在终端运行 <code>pwd</code>（PowerShell 可用{' '}
          <code>Get-Location</code>），确认显示主机上的项目路径。在 Git 仓库中用 <code>git status --short</code>{' '}
          核对改动。文件、Git、终端和 AI 都在主机上运行。
        </p>
      </div>
      <div className="divide-border border-border divide-y border-t">
        {questions.map(([question, answer]) => (
          <Collapsible key={question}>
            <CollapsibleTrigger variant="row" className="gap-2 py-2.5 text-xs">
              {question}
              <ChevronDown className="text-muted-foreground size-3.5 shrink-0 group-data-[state=open]:rotate-180" />
            </CollapsibleTrigger>
            <CollapsibleContent className="text-muted-foreground pr-4 pb-3">{answer}</CollapsibleContent>
          </Collapsible>
        ))}
      </div>
    </div>
  );
}

const topics = [
  { label: '开启共享', content: <Steps steps={sharing} /> },
  { label: '即时配对', content: <Steps steps={instant} /> },
  { label: '异地配对', content: <Steps steps={asynchronous} /> },
  { label: '手机连接', content: null },
  { label: '使用与排查', content: <Troubleshooting /> },
];

export function RemoteConnectionGuide({ available, entry = '' }: { available: boolean; entry?: string }) {
  const [topic, setTopic] = useState('开启共享');
  function goTo(id: string) {
    const section = document.getElementById(id);
    section?.scrollIntoView({ block: 'start' });
    section?.focus({ preventScroll: true });
  }
  return (
    <Collapsible className={cn(pageCard, '@container overflow-hidden')} data-remote-guide="">
      <CollapsibleTrigger variant="full-bleed-row" aria-label="连接教程" className="gap-3 px-5 py-3">
        <BookOpen className="text-muted-foreground size-4 shrink-0" />
        <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-0.5">
          <span className="text-[13px] font-semibold">连接教程</span>
          <span className="text-muted-foreground text-xs font-normal">共享项目、配对电脑或手机和排查连接问题</span>
        </span>
        <ChevronDown className="text-muted-foreground size-4 shrink-0 group-data-[state=open]:rotate-180" />
      </CollapsibleTrigger>
      <CollapsibleContent className="space-y-4 px-5 pt-1 pb-4 text-xs leading-5 wrap-anywhere">
        <ToggleGroup
          type="single"
          aria-label="教程章节"
          variant="segmented-card"
          size="xs"
          spacing={1}
          className="@sm:grid-cols-3 @xl:grid-cols-5"
          value={topic}
          onValueChange={(next) => {
            if (next) setTopic(next);
          }}
        >
          {topics.map(({ label }) => (
            <ToggleGroupItem key={label} value={label}>
              {label}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
        <div role="region" aria-label={topic} className="select-text">
          {topic === '手机连接' ? <MobileSteps entry={entry} /> : topics.find(({ label }) => label === topic)?.content}
        </div>
        <div className="text-muted-foreground flex items-start gap-2">
          <ShieldCheck className="mt-0.5 size-4 shrink-0" />
          <p>
            配对后默认拥有完整工作区权限，无需额外功能授权；可浏览并添加主机账户有权访问的所有目录，使用文件、Git、终端、AI、编排与自动化。只授权自己的可信设备。
          </p>
        </div>
        {available && (
          <div className="border-border flex flex-wrap gap-2 border-t pt-3">
            <Button size="xs" variant="outline" type="button" onClick={() => goTo('remote-sharing')}>
              前往此电脑
              <ArrowDown />
            </Button>
            <Button size="xs" variant="outline" type="button" onClick={() => goTo('remote-servers')}>
              前往远程服务器
              <ArrowDown />
            </Button>
          </div>
        )}
      </CollapsibleContent>
    </Collapsible>
  );
}
