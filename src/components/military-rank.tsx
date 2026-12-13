import { useId, useState } from "react";
import { BookOpen, Check, X } from "lucide-react";
import { rankCatalog, rankOptions } from "../domain/military-ranks";
import { rankEras, rankStatuses, rankStatusLabel } from "../domain/rank-record";
import type { Person, PersonEvent } from "../domain/types";

export function RankFields({ event, sex, disabled, update }: {
  event: PersonEvent;
  sex: Person["sex"];
  disabled: boolean;
  update: (patch: Partial<PersonEvent>) => void;
}) {
  const [open, setOpen] = useState(false);
  const [group, setGroup] = useState("");
  const [browse, setBrowse] = useState(false);
  const id = useId();
  const era = event.rankEra;
  const options = open ? rankOptions(era, browse ? "" : event.title || "", group) : [];
  return <>
    <label>Государство
      <select value={era || ""} disabled={disabled} onChange={(e) => {
        setGroup("");
        update({ rankEra: (e.target.value || undefined) as PersonEvent["rankEra"] });
      }}>
        <option value="">Не указано</option>
        {Object.entries(rankEras).map(([key, value]) => <option value={key} key={key}>{value}</option>)}
      </select>
    </label>
    <div className="rank-picker">
      <div className="rank-heading">
        <label htmlFor={id}>Звание или чин</label>
        <button type="button" disabled={disabled} aria-expanded={open} aria-controls={id + "-options"}
          onClick={() => { setOpen(!open); setGroup(""); setBrowse(true); }}>
          {open ? <X size={14} /> : <BookOpen size={14} />}{open ? "Скрыть" : "Справочник"}
        </button>
      </div>
      <textarea id={id} rows={2} maxLength={1000} autoComplete="off" disabled={disabled}
        value={event.title || ""} placeholder="Начните вводить звание"
        onChange={(e) => { setOpen(true); setBrowse(false); update({ title: e.target.value.replace(/[\r\n]+/g, " ") || undefined }); }}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.nativeEvent.isComposing) {
            e.preventDefault();
            if (open && options.length === 1) { update({ title: options[0] }); setOpen(false); }
          }
          if (open && e.key === "Escape") { e.preventDefault(); e.stopPropagation(); setOpen(false); }
        }} />
      <div hidden={!open} id={id + "-options"}>
        {era && <select aria-label="Раздел справочника" value={group} onChange={(e) => setGroup(e.target.value)}>
          <option value="">Все разделы</option>
          {rankCatalog[era].map(({ label }) => <option key={label}>{label}</option>)}
        </select>}
        <div className="rank-options" role="group" aria-label="Подходящие звания" key={group + (event.title || "")}>
          {options.map((name) => <button key={name} type="button" onClick={() => {
            update({ title: name }); setOpen(false); setGroup("");
            document.getElementById(id)?.focus();
          }}>{name}{event.title === name && <Check size={16} />}</button>)}
        </div>
        {!options.length && <small role="status">Совпадений нет. Можно сохранить формулировку из документа.</small>}
      </div>
    </div>
    <label>Статус
      <select value={event.rankStatus || ""} disabled={disabled}
        onChange={(e) => update({ rankStatus: (e.target.value || undefined) as PersonEvent["rankStatus"] })}>
        <option value="">Не указан</option>
        {Object.keys(rankStatuses).map((key) => <option key={key} value={key}>
          {rankStatusLabel(key as keyof typeof rankStatuses, sex)}
        </option>)}
      </select>
    </label>
  </>;
}
