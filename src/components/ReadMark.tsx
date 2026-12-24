import { t } from '../i18n';

/** Keep the rating on the left and the read ribbon on the right. */
export default function ReadMark() {
  return (
    <img
      src="/read-ribbon.webp"
      className="pointer-events-none absolute top-0 right-[3%] z-[6] w-[clamp(12px,11%,22px)] h-auto drop-shadow-md"
      alt={t('common.read')}
      title={t('common.read')}
    />
  );
}
