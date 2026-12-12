import { Card } from "@/components/ui";
import type { progressOf } from "@/lib/stats";

// Nivel, barra de experiencia e insignias. Las que aún no tiene se ven
// apagadas con su objetivo: son metas, no un aviso de lo que le falta.
export function ProgressCard({ xp, level, badges }: ReturnType<typeof progressOf>) {
  const pct = Math.round(((xp - level.from) / (level.to - level.from)) * 100);
  return (
    <Card className="mb-6">
      <div className="flex items-baseline justify-between mb-2">
        <p className="font-black text-lg">
          Nivel {level.level} · {level.name}
        </p>
        <p className="text-sm text-muted font-bold">{xp.toLocaleString("es")} XP</p>
      </div>
      <div className="h-3 rounded-full bg-white/10 overflow-hidden mb-1">
        <div className="h-full bg-k-yellow transition-all" style={{ width: `${pct}%` }} />
      </div>
      <p className="text-xs text-muted mb-4">Te faltan {(level.to - xp).toLocaleString("es")} XP para el nivel {level.level + 1}. ¡Cada respuesta suma, aunque falles!</p>
      <div className="grid grid-cols-4 gap-2">
        {badges.map((b) => (
          <div key={b.name} title={b.goal} className={`rounded-xl p-2 text-center ${b.earned ? "bg-white/10" : "opacity-35"}`}>
            <p className="text-2xl">{b.emoji}</p>
            <p className="text-[11px] font-bold leading-tight">{b.name}</p>
            {!b.earned && <p className="text-[10px] text-muted leading-tight mt-0.5">{b.goal}</p>}
          </div>
        ))}
      </div>
    </Card>
  );
}
