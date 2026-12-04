import { useId } from 'react';
import frogs from './assets/frog-icons.png';

export function TokoPostmark() {
  // 账号弹层与房间首页可能同时挂载，各自使用独立的路径和裁剪区域。
  const id = useId();
  return (
    <svg className="toko-postmark" viewBox="0 0 142 106" role="img" aria-label="TokoTOko 旅行邮戳，青蛙 toko">
      <defs>
        <path id={`${id}-upper`} d="M52 53a36 36 0 0 1 72 0" />
        <path id={`${id}-lower`} d="M43 53a45 45 0 0 0 90 0" />
        <clipPath id={`${id}-portrait`}><circle cx="88" cy="53" r="30" /></clipPath>
      </defs>
      <g fill="none" stroke="currentColor" strokeLinecap="round">
        <path strokeWidth="2" d="M2 38c14-11 23 10 39 0M1 49c15-11 23 10 37 0M2 60c14-11 22 10 37 0" />
        <circle cx="88" cy="53" r="50" strokeWidth="2.3" />
        <circle cx="88" cy="53" r="31.5" strokeWidth="1.4" />
      </g>
      <g fill="currentColor">
        <text fontSize="15" fontWeight="700" letterSpacing="0.8" textAnchor="middle">
          <textPath href={`#${id}-upper`} startOffset="50%">TokoTOko</textPath>
        </text>
        <text fontSize="11" fontWeight="600" letterSpacing="2" textAnchor="middle">
          <textPath href={`#${id}-lower`} startOffset="50%">TRAVEL CLUB</textPath>
        </text>
        <circle cx="47" cy="57" r="2.5" /><circle cx="129" cy="57" r="2.5" />
      </g>
      <g clipPath={`url(#${id}-portrait)`}>
        <circle cx="99" cy="37" r="8" fill="var(--marker)" />
        {/* 复用图集左上角的原版 toko，裁出探头的半身像。 */}
        <image href={frogs} x="32" y="37" width="296" height="166.6" />
      </g>
    </svg>
  );
}
