// 图片占位符：海报加载完成前显示
const ImagePlaceholder = ({ aspectRatio }: { aspectRatio: string }) => (
  <div
    className={`w-full ${aspectRatio} animate-pulse rounded-lg bg-white/[0.06]`}
    aria-hidden='true'
  />
);

export { ImagePlaceholder };
