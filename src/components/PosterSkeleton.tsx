/** 海报加载占位：海报、标题、信息三块 */
export default function PosterSkeleton({
  className = '',
}: {
  className?: string;
}) {
  return (
    <div className={className} aria-hidden='true'>
      <div className='aspect-[2/3] w-full animate-pulse rounded-lg bg-white/[0.06]' />
      <div className='mt-2.5 h-4 w-4/5 animate-pulse rounded bg-white/[0.06]' />
      <div className='mt-1.5 h-3 w-1/2 animate-pulse rounded bg-white/[0.04]' />
    </div>
  );
}
