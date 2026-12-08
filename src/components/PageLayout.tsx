import { isLibraryPath } from '@/lib/nav';

import LibraryTabs from './LibraryTabs';
import MobileTabBar from './MobileTabBar';
import TopNav from './TopNav';

interface PageLayoutProps {
  children: React.ReactNode;
  activePath?: string;
  /** 首页：顶部导航压在大图上，内容从页面最顶端开始 */
  overlayHeader?: boolean;
}

const PageLayout = ({
  children,
  activePath = '/',
  overlayHeader = false,
}: PageLayoutProps) => {
  const isPlayer = activePath.startsWith('/play');
  const isLibrary = isLibraryPath(activePath);

  return (
    <div className='min-h-screen w-full'>
      <TopNav
        activePath={activePath}
        overlay={overlayHeader}
        showBack={isPlayer}
      />

      <main
        className={`min-w-0 ${
          overlayHeader
            ? ''
            : 'pt-[calc(3rem_+_env(safe-area-inset-top))] md:pt-16'
        } ${
          isPlayer
            ? 'pb-10'
            : 'pb-[calc(4.5rem_+_env(safe-area-inset-bottom))] md:pb-16'
        }`}
      >
        {isLibrary && <LibraryTabs activePath={activePath} />}
        {children}
      </main>

      {/* 播放页不显示底部导航，留出完整的观看空间 */}
      {!isPlayer && <MobileTabBar activePath={activePath} />}
    </div>
  );
};

export default PageLayout;
