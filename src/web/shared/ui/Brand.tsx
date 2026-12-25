import { productName } from '../../../shared/brand';

export function BrandIcon({ size }: { size: number }) {
  return <img className="brand-mark" src="/brand/icon.svg" width={size} height={size} alt="" draggable={false}/>;
}

export default function Brand({ compact = false }: { compact?: boolean }) {
  return <div className={compact ? 'brand brand-compact' : 'brand'}>
    <BrandIcon size={compact ? 36 : 45}/>
    <div><strong>{productName}</strong><span>MongoDB 工作台</span></div>
  </div>;
}
