import type { ReactNode } from "react";
import { geogridPoints, type GeogridSnapshot } from "@/lib/local-geogrid/model";

// Fond de plan OpenStreetMap (rues, communes) sous les points d'une carte Google Maps : les tuiles sont chargées par le
// navigateur, tout est placé en pourcentage (projection Web Mercator) pour suivre la largeur de l'écran.
const ZOOM = 13, TILE = 256;
const worldX = (lng: number) => ((lng + 180) / 360) * TILE * 2 ** ZOOM;
const worldY = (lat: number) => { const s = Math.sin((lat * Math.PI) / 180); return (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * TILE * 2 ** ZOOM; };

export type StreetMapDot = { className: string; label: ReactNode; title: string; small?: boolean };
export type StreetMapPin = { lat: number; lng: number; label: string; title: string };

export function StreetMap({ grid, dot, pins = [], ariaLabel }: { grid: Pick<GeogridSnapshot, "center" | "size" | "spacingKm">; dot: (index: number) => StreetMapDot; pins?: StreetMapPin[]; ariaLabel: string }) {
  const half = ((grid.size - 1) / 2 + 0.5) * grid.spacingKm;
  const dLat = half / 111.32, dLng = half / (111.32 * Math.cos((grid.center.lat * Math.PI) / 180));
  const minX = worldX(grid.center.lng - dLng), maxX = worldX(grid.center.lng + dLng), minY = worldY(grid.center.lat + dLat), maxY = worldY(grid.center.lat - dLat);
  const w = maxX - minX, h = maxY - minY;
  const pos = (lat: number, lng: number) => ({ left: `${((worldX(lng) - minX) / w) * 100}%`, top: `${((worldY(lat) - minY) / h) * 100}%` });
  const tiles: { x: number; y: number }[] = [];
  for (let x = Math.floor(minX / TILE); x <= Math.floor(maxX / TILE); x++) for (let y = Math.floor(minY / TILE); y <= Math.floor(maxY / TILE); y++) tiles.push({ x, y });
  const inside = (lat: number, lng: number) => Math.abs(lat - grid.center.lat) < dLat * 0.97 && Math.abs(lng - grid.center.lng) < dLng * 0.97;
  return (
    <div className="relative w-full overflow-hidden rounded-md border border-border bg-surface-sunken" style={{ aspectRatio: `${w} / ${h}` }} role="img" aria-label={ariaLabel}>
      {tiles.map((t) => (
        // eslint-disable-next-line @next/next/no-img-element
        <img key={`${t.x}-${t.y}`} src={`https://tile.openstreetmap.org/${ZOOM}/${t.x}/${t.y}.png`} alt="" loading="lazy" draggable={false}
          className="absolute max-w-none select-none opacity-90"
          style={{ left: `${((t.x * TILE - minX) / w) * 100}%`, top: `${((t.y * TILE - minY) / h) * 100}%`, width: `${(TILE / w) * 100}%`, height: `${(TILE / h) * 100}%` }} />
      ))}
      {geogridPoints(grid.center, grid.size, grid.spacingKm).map((point, i) => {
        const d = dot(i);
        return (
          <span key={i} title={d.title} style={pos(point.lat, point.lng)}
            className={`absolute flex ${d.small ? (d.label === "" ? "size-[3%] border-2" : "size-[4.2%] border text-[8px]") : "size-[6.5%] border-2 text-[clamp(8px,1.8vw,12px)]"} -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full border-surface font-bold shadow-sm ${d.className}`}>{d.label}</span>
        );
      })}
      {grid.center.origin === "listing" && <span className="pointer-events-none absolute size-[13%] -translate-x-1/2 -translate-y-1/2 rounded-full border-[3px] border-accent" style={pos(grid.center.lat, grid.center.lng)} />}
      {pins.filter((pin) => inside(pin.lat, pin.lng)).map((pin) => (
        <span key={`${pin.label}-${pin.title}`} title={pin.title} style={pos(pin.lat, pin.lng)}
          className="absolute flex size-5 -translate-x-1/2 -translate-y-full items-center justify-center rounded-full rounded-br-none border border-surface bg-foreground text-[10px] font-bold text-background shadow">{pin.label}</span>
      ))}
      <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer" className="absolute bottom-0 right-0 bg-surface/80 px-1 text-[9px] text-muted">© OpenStreetMap</a>
    </div>
  );
}
