import { forwardRef } from 'react';
import type { LucideProps } from 'lucide-react';
import dingTalk from '../../icons/dingtalk.png';
import jenkins from '../../icons/jenkins.png';
import knowledgeBase from '../../icons/knowledge-base.svg';
import tapd from '../../icons/tapd.svg';
import testAPI from '../../icons/test-api.svg';
import testDesktop from '../../icons/test-desktop.svg';
import testTrial from '../../icons/test-trial.svg';
import testWeb from '../../icons/test-web.svg';
import workCalendar from '../../icons/work-calendar.svg';
import workBot from '../../icons/work-bot.svg';

// Only local, bundled images are eligible. A panel can name a brand but
// cannot supply a URL or markup to the trusted WebView.
function brandIcon(name: string, source: string) {
  return forwardRef<SVGSVGElement, LucideProps>(function BrandIcon({ size = 16, className, 'aria-label': label }, ref) {
    return (
      <svg
        ref={ref}
        data-brand={name}
        aria-label={label}
        aria-hidden={!label}
        className={className}
        width={size}
        height={size}
        viewBox="0 0 24 24"
      >
        <image href={source} width="24" height="24" />
      </svg>
    );
  });
}

export const DingTalkIcon = brandIcon('dingtalk', dingTalk);
export const brandIcons: Readonly<Record<string, typeof DingTalkIcon>> = {
  dingtalk: DingTalkIcon,
  /*! Jenkins project (https://jenkins.io/) logo by Frontside, unmodified, https://creativecommons.org/licenses/by-sa/3.0/ */
  jenkins: brandIcon('jenkins', jenkins),
  'knowledge-base': brandIcon('knowledge-base', knowledgeBase),
  // Vector rendering of the bundled TAPD favicon (https://www.tapd.cn/favicon_new.png).
  tapd: brandIcon('tapd', tapd),
  'test-api': brandIcon('test-api', testAPI),
  'test-desktop': brandIcon('test-desktop', testDesktop),
  'test-trial': brandIcon('test-trial', testTrial),
  'test-web': brandIcon('test-web', testWeb),
  'work-calendar': brandIcon('work-calendar', workCalendar),
  'work-bot': brandIcon('work-bot', workBot),
};
