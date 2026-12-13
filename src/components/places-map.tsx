import { archiveFetch } from "../data/archive-fetch.ts";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import { List, LocateFixed, MapPin, PanelRightClose, PanelRightOpen, Search, X } from "lucide-react";
import {
  fullName,
  plural,
  dateLabel,
  owns,
  type Family,
  type ArchiveUser,
  type PlaceLocation,
  type Person,
  type ArchivePhoto,
} from "../domain";
import {
  familyPlaces,
  parsePlaceCoordinates,
  placeKey,
  placeSearch,
  type PlaceCandidate,
  type PlaceResult,
} from "../domain/places";
import { isArchiveOwner } from "../domain/access.ts";
import { Avatar } from "./person-panel";
import { portraitMarker, markerPeople } from "./map-portrait-marker";
import { useDockSwipe } from "../hooks/useDockSwipe";
import { useNarrowScreen } from "../hooks/useNarrowScreen";
import { photoLabel } from "../domain/photo-metadata";
import { mediaPreview } from "../data/media-preview";

type Point = PlaceCandidate & {
  key: string;
  title: string;
  people: Person[];
  photos: ArchivePhoto[];
};
function MapSurface({
  points,
  selected,
  onSelect,
  onPoint,
  picking,
}: {
  points: Point[];
  selected: string;
  onSelect: (id: string) => void;
  onPoint: (point: PlaceCandidate) => void;
  picking: boolean;
}) {
  const host = useRef<HTMLDivElement>(null),
    map = useRef<L.Map | null>(null),
    handlers = useRef({ onSelect, onPoint, picking }),
    fitted = useRef(false);
  useEffect(() => {
    handlers.current = { onSelect, onPoint, picking };
  }, [onSelect, onPoint, picking]);
  useEffect(() => {
    const instance = L.map(host.current!, {
      zoomControl: false,
      scrollWheelZoom: true,
    }).setView([56, 60], 4);
    instance.attributionControl.setPrefix(false);
    map.current = instance;
    L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
      maxZoom: 19,
      attribution:
        '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
    }).addTo(instance);
    L.control
      .zoom({
        position: "bottomright",
        zoomInTitle: "Увеличить масштаб",
        zoomOutTitle: "Уменьшить масштаб",
      })
      .addTo(instance);
    instance.on("click", (e: L.LeafletMouseEvent) => {
      if (handlers.current.picking)
        handlers.current.onPoint({
          lat: e.latlng.lat,
          lon: e.latlng.lng,
          label: "Точка указана на карте",
          name: "",
        });
    });
    const observer = new ResizeObserver(() =>
      instance.invalidateSize({ pan: false }),
    );
    observer.observe(host.current!);
    return () => {
      observer.disconnect();
      instance.remove();
      map.current = null;
    };
  }, []);
  useEffect(() => {
    const instance = map.current;
    if (!instance) return;
    const layer = L.layerGroup().addTo(instance);
    const buckets = new Map<string, Point[]>();
    for (const p of points) {
      const key = `${p.lat}:${p.lon}`;
      const group = buckets.get(key) || [];
      group.push(p);
      buckets.set(key, group);
    }
    for (const group of buckets.values()) {
      const point = group.find((p) => p.key === selected) || group[0];
      const members = markerPeople(group.flatMap((p) => p.people));
      const photos = [
        ...new Map(
          group.flatMap((p) => p.photos).map((p) => [p.id, p]),
        ).values(),
      ];
      const portrait = portraitMarker(members, photos);
      const marker = L.marker([point.lat, point.lon], {
        icon: L.divIcon({
          className: `family-map-pin${group.some((p) => p.key === selected) ? " selected" : ""}`,
          html: portrait.content,
          iconSize: [portrait.width, 48],
          iconAnchor: [portrait.width / 2, 24],
        }),
        title: `${group.map((p) => p.title).join(" / ")} · ${members.length} чел. · ${photos.length} фото`,
        keyboard: true,
        bubblingMouseEvents: false,
      }).addTo(layer);
      const text = document.createElement("span");
      text.textContent = group.map((p) => p.title).join(" / ");
      marker.bindTooltip(text, { direction: "top", offset: [0, -26] });
      marker.on("click", () => handlers.current.onSelect(point.key));
    }
    if (!fitted.current && points.length) {
      fitted.current = true;
      instance.fitBounds(L.latLngBounds(points.map((p) => [p.lat, p.lon])), {
        maxZoom: 9,
        padding: [40, 40],
        animate: false,
      });
    }
    return () => {
      instance.removeLayer(layer);
    };
  }, [points, selected]);
  const selectedPoint = points.find((p) => p.key === selected);
  const selectedLat = selectedPoint?.lat,
    selectedLon = selectedPoint?.lon;
  useEffect(() => {
    if (selectedLat !== undefined && selectedLon !== undefined && map.current)
      map.current.setView(
        [selectedLat, selectedLon],
        Math.max(7, map.current.getZoom()),
        { animate: false },
      );
  }, [selected, selectedLat, selectedLon]);
  return (
    <div className={`family-map-surface${picking ? " picking" : ""}`}>
      <div
        className="family-map-tiles"
        ref={host}
        role="region"
        aria-label="Карта мест рождения и смерти. Сведения о людях доступны в списке мест."
      />
      <button
        className="map-fit"
        type="button"
        disabled={!points.length}
        onClick={() => {
          if (points.length)
            map.current?.fitBounds(
              L.latLngBounds(points.map((p) => [p.lat, p.lon])),
              { padding: [40, 40], maxZoom: 10 },
            );
        }}
      >
        <LocateFixed size={17} />
        Все места
      </button>
      {picking && (
        <p className="map-pick-notice">Нажмите на нужное место на карте</p>
      )}
    </div>
  );
}

export default function PlacesMap({
  family,
  user,
  canEdit,
  busy,
  save,
  onPerson,
  onPhoto,
}: {
  family: Family;
  user: ArchiveUser | null;
  canEdit: boolean;
  busy: boolean;
  save: (family: Family) => Promise<Family>;
  onPerson: (id: string) => void;
  onPhoto: (id: string, photoIds?: string[]) => void;
}) {
  const places = useMemo(
    () => familyPlaces(family.people, family.photos),
    [family.people, family.photos],
  );
  const [listOpen, setListOpen] = useState(false);
  const [sidebarHidden, setSidebarHidden] = useState(false);
  const narrow = useNarrowScreen();
  const sidebar = useRef<HTMLElement>(null),
    drawerHeading = useRef<HTMLDivElement>(null),
    listButton = useRef<HTMLButtonElement>(null);
  const closeList = useCallback(() => {
    setListOpen(false);
    listButton.current?.focus({ preventScroll: true });
  }, []);
  const expandList = useCallback(() => setListOpen(true), []);
  useDockSwipe(sidebar, drawerHeading, true, listOpen, closeList, expandList);
  useEffect(() => {
    if (!listOpen || !matchMedia("(max-width: 899px)").matches) return;
    drawerHeading.current
      ?.querySelector("button")
      ?.focus({ preventScroll: true });
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") closeList();
    };
    document.addEventListener("keydown", escape);
    return () => document.removeEventListener("keydown", escape);
  }, [listOpen, closeList]);
  const [selected, setSelected] = useState(""),
    [results, setResults] = useState<Record<string, PlaceResult>>({}),
    [errors, setErrors] = useState<Record<string, string>>({}),
    [loading, setLoading] = useState(false),
    [limit, setLimit] = useState(50),
    [attempt, setAttempt] = useState(0);
  const owner = isArchiveOwner(user);
  const [external, setExternal] = useState<boolean | null>(owner ? null : true);
  const [preferenceError, setPreferenceError] = useState("");
  const [updating, setUpdating] = useState(false);
  useEffect(() => {
    if (!owner) return;
    const controller = new AbortController();
    void archiveFetch("/api/settings", { signal: controller.signal }).then(async response => {
      if (!response.ok) throw new Error();
      const settings = await response.json();
      if (!controller.signal.aborted) setExternal(settings.externalGeocoding !== false);
    }).catch(() => {
      if (!controller.signal.aborted) setPreferenceError("Не удалось прочитать настройки поиска мест");
    });
    return () => controller.abort();
  }, [owner]);
  async function changeExternal(enabled: boolean) {
    setUpdating(true);
    setPreferenceError("");
    try {
      const response = await archiveFetch("/api/settings", {
        method: "PUT", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ publicTree: false, publicAlbums: false, externalGeocoding: enabled }),
      });
      if (!response.ok) throw new Error();
      setExternal((await response.json()).externalGeocoding !== false);
      setResults({});
      setLoading(false);
      setErrors({});
    } catch {
      setPreferenceError("Не удалось сохранить настройку поиска мест");
    } finally { setUpdating(false); }
  }
  const [search, setSearch] = useState(""),
    [candidates, setCandidates] = useState<PlaceCandidate[] | null>(null),
    [searching, setSearching] = useState(false),
    [searchNotice, setSearchNotice] = useState<string | null>(null),
    [error, setError] = useState(""),
    [picking, setPicking] = useState(false),
    [picked, setPicked] = useState<PlaceCandidate | null>(null);
  const [manualCoordinates, setManualCoordinates] = useState({
    lat: "",
    lon: "",
  });
  const [coordinateText, setCoordinateText] = useState("");
  const request = useRef(0),
    resultRef = useRef(results);
  useEffect(() => {
    resultRef.current = results;
  }, [results]);
  useEffect(() => {
    if (!external || updating) return;
    let active = true;
    const controller = new AbortController();
    async function load() {
      setLoading(true);
      for (const place of places.slice(0, limit)) {
        if (!active) break;
        if (place.location || resultRef.current[place.key]) continue;
        const query = placeSearch(place.name);
        if (query.length < 2) continue;
        try {
          const response = await archiveFetch(
            `/api/places/locate?q=${encodeURIComponent(query)}`,
            { headers: { "X-Drevo-Map": "1" }, signal: controller.signal },
          );
          const result = await response.json();
          if (!response.ok)
            throw new Error(result.error || "Не удалось найти место");
          if (active && result.disabled) { setExternal(false); break; }
          if (active) {
            resultRef.current = { ...resultRef.current, [place.key]: result };
            setResults(resultRef.current);
            setErrors((values) => {
              const next = { ...values };
              delete next[place.key];
              return next;
            });
          }
        } catch (e) {
          if (active)
            setErrors((values) => ({
              ...values,
              [place.key]: (e as Error).message,
            }));
        }
      }
      if (active) setLoading(false);
    }
    void load();
    return () => {
      active = false;
      controller.abort();
    };
  }, [places, limit, attempt, external, updating]);
  const points = useMemo(
    () =>
      places.flatMap((p) => {
        const point = p.location || results[p.key]?.automatic;
        return point
          ? [
              {
                ...point,
                label: point.label || p.name,
                name: p.name,
                key: p.key,
                title: p.name,
                people: p.events.map((e) => e.person),
                photos: p.photos,
              },
            ]
          : [];
      }),
    [places, results],
  );
  const current = places.find((p) => p.key === selected),
    editable = canEdit && current && (current.events.some((e) => owns(user, e.person)) ||
      current.photos.some((photo) => owns(user, photo))),
    activeSearchNotice =
      searchNotice ?? (current ? results[current.key]?.notice : "");
  function select(id: string) {
    request.current++;
    setSelected(id);
    setListOpen(true);
    setSidebarHidden(false);
    sidebar.current?.scrollTo({ top: 0 });
    setCandidates(null);
    setSearch(placeSearch(places.find((p) => p.key === id)?.name || ""));
    setSearchNotice(null);
    setError("");
    setSearching(false);
    setPicked(null);
    setManualCoordinates({ lat: "", lon: "" });
    setCoordinateText("");
    setPicking(false);
  }
  function setManualCoordinate(field: "lat" | "lon", value: string) {
    setSearchNotice("");
    setError("");
    setCoordinateText("");
    const next = { ...manualCoordinates, [field]: value };
    setManualCoordinates(next);
    const lat = Number(next.lat),
      lon = Number(next.lon);
    setPicked(
      next.lat !== "" &&
        next.lon !== "" &&
        Number.isFinite(lat) &&
        lat >= -90 &&
        lat <= 90 &&
        Number.isFinite(lon) &&
        lon >= -180 &&
        lon <= 180
        ? {
            lat,
            lon,
            label: "Координаты указаны вручную",
            name: "",
          }
        : null,
    );
  }
  function setCoordinatePair(value: string) {
    setCoordinateText(value);
    setSearchNotice("");
    setError("");
    const point = parsePlaceCoordinates(value);
    setPicked(
      point
        ? { ...point, label: "Координаты указаны вручную", name: "" }
        : null,
    );
    setManualCoordinates(
      point
        ? { lat: String(point.lat), lon: String(point.lon) }
        : { lat: "", lon: "" },
    );
  }
  async function find() {
    if (!external || !placeSearch(search)) return;
    setCandidates([]);
    setPicked(null);
    const id = ++request.current;
    setSearching(true);
    setSearchNotice("");
    setError("");
    try {
      const response = await archiveFetch(
        `/api/places/locate?q=${encodeURIComponent(placeSearch(search))}`,
        { headers: { "X-Drevo-Map": "1" } },
      );
      const data = await response.json();
      if (!response.ok) throw new Error(data.error);
      if (request.current === id) {
        if (data.disabled) setExternal(false);
        setCandidates(data.candidates);
        setSearchNotice(data.notice || "");
        if (!data.candidates.length && !data.notice)
          setError(
            "Место не найдено. Уточните название или укажите точку на карте.",
          );
      }
    } catch (e) {
      if (request.current === id) setError((e as Error).message);
    } finally {
      if (request.current === id) setSearching(false);
    }
  }
  async function locate(point: PlaceCandidate) {
    if (!current || !editable) return;
    setError("");
    try {
      const next = {
        ...family,
        photos: family.photos?.map((photo) =>
          photo.place && placeKey(photo.place) === current.key && owns(user, photo)
            ? { ...photo, location: { place: photo.place, lat: point.lat, lon: point.lon, label: point.label } }
            : photo),
        people: family.people.map((person) => {
          if (!owns(user, person)) return person;
          const updated = { ...person };
          if (person.events)
            updated.events = person.events.map((event) =>
              event.place && placeKey(event.place) === current.key
                ? {
                    ...event,
                    location: {
                      place: event.place,
                      lat: point.lat,
                      lon: point.lon,
                      label: point.label,
                    },
                  }
                : event,
            );
          for (const kind of ["birth", "death"] as const)
            if (placeKey(person[`${kind}Place`] || "") === current.key)
              updated[`${kind}Location`] = {
                place: person[`${kind}Place`]!,
                lat: point.lat,
                lon: point.lon,
                label: point.label,
              } satisfies PlaceLocation;
          return updated;
        }),
      };
      const id = ++request.current;
      setSearching(false);
      await save(next);
      if (request.current !== id) return;
      setPicking(false);
      setPicked(null);
      setCandidates([]);
    } catch (e) {
      setError((e as Error).message);
    }
  }
  const displayPoints =
    picked && current
      ? [
          ...points.filter((p) => p.key !== current.key),
          {
            ...picked,
            key: current.key,
            title: current.name,
            people: current.events.map((event) => event.person),
            photos: current.photos,
          },
        ]
      : points;
  return (
    <section className="places-workspace">
      <h1 className="sr-only">Места</h1>
      <div className={`places-content${!narrow && sidebarHidden ? " is-sidebar-hidden" : ""}`}>
        <MapSurface
          points={displayPoints}
          selected={selected}
          onSelect={select}
          picking={picking}
          onPoint={(point) => {
            setSearchNotice("");
            setError("");
            setPicked(point);
            setManualCoordinates({
              lat: String(point.lat),
              lon: String(point.lon),
            });
            setCoordinateText("");
          }}
        />
        <button
          ref={listButton}
          className="map-list-toggle"
          aria-expanded={narrow ? listOpen : !sidebarHidden}
          aria-controls="places-list-panel"
          aria-label={narrow || sidebarHidden ? "Показать список мест" : "Скрыть список мест"}
          title={narrow || sidebarHidden ? "Показать список мест" : "Скрыть список мест"}
          onClick={() => narrow ? select("") : setSidebarHidden(hidden => !hidden)}
        >
          {narrow ? <List size={18} /> : sidebarHidden ? <PanelRightOpen size={18} /> : <PanelRightClose size={18} />}
          {narrow && <>Список мест · {places.length}</>}
        </button>
        <aside
          ref={sidebar}
          id="places-list-panel"
          className={`places-sidebar${listOpen ? " is-open" : ""}`}
          hidden={!narrow && sidebarHidden}
          aria-label="Места и люди"
        >
          <div ref={drawerHeading} className="places-drawer-heading">
            <span>
              <i aria-hidden="true" />
              Места семьи
            </span>
            <button onClick={closeList} aria-label="Закрыть список мест">
              <X size={20} />
            </button>
          </div>
          <p className="places-count">
            {places.length} {plural(places.length, "место", "места", "мест")} ·{" "}
            {points.length} на карте
            {external && loading ? " · ищем остальные…" : ""}
          </p>
          {!current ? (
            <>
              <p className="places-intro">
                Места рождения, смерти и съёмки фотографий отмечаются здесь
                автоматически. Точки показывают населённые пункты и не
                обозначают маршруты переездов.
              </p>
              {owner && external !== null && <label className="places-provider">
                <input type="checkbox" checked={updating ? !external : external} disabled={updating}
                  onChange={(e) => void changeExternal(e.target.checked)} />
                Внешний поиск мест для всего древа
              </label>}
              {preferenceError && <p role="alert">{preferenceError}</p>}
              {external !== null && <p className="place-input-notice">{external
                ? "Для поиска передаём названия населённых пунктов и регионов в Photon и Wikidata."
                : "Внешний поиск отключён. Сохранённые точки остаются на карте."}</p>}
              {!places.length && (
                <p>
                  Укажите место в карточке человека или фотографии — оно
                  появится на карте.
                </p>
              )}
              <ul className="places-list">
                {places.map((p) => (
                  <li key={p.key}>
                    <button onClick={() => select(p.key)}>
                      <MapPin size={18} />
                      <span>
                        <b>{p.name}</b>
                        <small>
                          {new Set(p.events.map((e) => e.person.id)).size} чел.
                          {p.photos.length
                            ? ` · ${p.photos.length} фото`
                            : ""}·{" "}
                          {p.location
                            ? "Точка уточнена"
                            : results[p.key]?.automatic
                              ? "Найдено на карте"
                              : !external || !placeSearch(p.name) ? "Укажите точку вручную"
                              : errors[p.key]
                                ? "Поиск недоступен"
                                : results[p.key]
                                  ? "Нужно уточнить место"
                                  : "Ожидает поиска"}
                        </small>
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
              {external && places.length > limit && (
                <button
                  disabled={loading}
                  onClick={() => setLimit((n) => n + 50)}
                >
                  Найти следующие 50 мест
                </button>
              )}
              {!!Object.keys(errors).length && (
                <button
                  disabled={loading}
                  onClick={() => setAttempt((n) => n + 1)}
                >
                  Повторить поиск
                </button>
              )}
            </>
          ) : (
            <>
              <button className="map-back" onClick={() => select("")}>
                <X size={16} />
                Все места
              </button>
              <h2>{current.name}</h2>
              <p className="place-location-label">
                {current.location
                  ? current.location.label || [current.location.lat, current.location.lon].join(", ")
                  : results[current.key]?.automatic?.label || "Точка ещё не определена"}
              </p>
              {results[current.key]?.automatic?.source && (
                <a
                  className="map-source"
                  href={results[current.key].automatic!.source}
                  target="_blank"
                  rel="noreferrer"
                >
                  Название и координаты в Wikidata
                </a>
              )}
              <ul className="place-events">
                {current.events.map((event) => (
                  <li
                    key={`${event.person.id}:${event.kind}:${event.eventId || ""}`}
                  >
                    <button onClick={() => onPerson(event.person.id)}>
                      <Avatar person={event.person} />
                      <span>
                        <b>{fullName(event.person)}</b>
                        <small>
                          {event.label ||
                            (event.kind === "birth" ? "Рождение" : "Смерть")}
                          {event.date ? ` · ${dateLabel(event.date)}` : ""}
                        </small>
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
              {current.photos.length > 0 && (
                <section className="place-photos">
                  <h3>Снимки в этом месте</h3>
                  {current.photos.map((photo) => (
                    <button
                      key={photo.id}
                      onClick={() =>
                        onPhoto(
                          photo.id,
                          current.photos.map((p) => p.id),
                        )
                      }
                    >
                      <img
                        src={mediaPreview(photo.url)}
                        alt=""
                        loading="lazy"
                      />
                      <span>{photoLabel(photo)}</span>
                    </button>
                  ))}
                </section>
              )}
              {editable && (
                <details
                  className="place-correction"
                  open={!current.location && !results[current.key]?.automatic}
                >
                  <summary>Уточнить точку</summary>
                  <p>
                    Название сохранится. Новая точка заменит координаты всех доступных вам для редактирования событий и фото с этим названием.
                  </p>
                  {external && <>
                    <form
                      onSubmit={(e) => {
                        e.preventDefault();
                        void find();
                      }}
                    >
                      <label>
                        Название для поиска
                        <input
                          value={search}
                          maxLength={250}
                          onChange={(e) => {
                            request.current++;
                            setSearching(false);
                            setCandidates([]);
                            setPicked(null);
                            setCoordinateText("");
                            setManualCoordinates({ lat: "", lon: "" });
                            setSearch(e.target.value);
                            setSearchNotice("");
                            setError("");
                          }}
                        />
                      </label>
                      <button
                        disabled={searching || busy || placeSearch(search).length < 2}
                      >
                        <Search size={16} />
                        Найти
                      </button>
                    </form>
                    {placeSearch(search) !== search.trim() && <p className="place-input-notice">
                      {placeSearch(search) ? "Для поиска передадим «" + placeSearch(search) + "»" : "Укажите населённый пункт без адреса"}
                    </p>}
                    {activeSearchNotice && (
                      <p className="place-search-notice" role="status">
                        {activeSearchNotice}
                      </p>
                    )}
                    <ul className="map-candidates">
                      {(candidates ?? results[current.key]?.candidates ?? []
                      ).map((c) => (
                        <li key={`${c.lat}:${c.lon}`}>
                          <button disabled={busy} aria-pressed={picked === c} onClick={() => {
                            setPicking(false);
                            setPicked(c);
                            setCoordinateText([c.lat, c.lon].join(", "));
                            setError("");
                          }}>
                            {c.label}
                          </button>
                        </li>
                      ))}
                    </ul>
                  </>}
                  <button
                    disabled={busy}
                    onClick={() => {
                      setPicking(!picking);
                      setSearchNotice("");
                      setError("");
                      setPicked(null);
                      setManualCoordinates({ lat: "", lon: "" });
                      setCoordinateText("");
                    }}
                  >
                    <MapPin size={16} />
                    {picking ? "Завершить выбор точки" : "Указать на карте"}
                  </button>
                  <label>
                    Координаты
                    <input
                      type="text"
                      inputMode="text"
                      value={coordinateText}
                      placeholder="53°46′10.5″ N, 67°22′16.4″ E"
                      aria-describedby="place-coordinate-hint"
                      aria-invalid={Boolean(
                        coordinateText.trim() &&
                        !parsePlaceCoordinates(coordinateText),
                      )}
                      onChange={(event) =>
                        setCoordinatePair(event.target.value)
                      }
                    />
                  </label>
                  <p id="place-coordinate-hint" className="place-input-notice">
                    Градусы, минуты и секунды или десятичные градусы через
                    запятую.
                  </p>
                  {picking && (
                    <div className="form-grid">
                      <label>
                        Широта
                        <input
                          type="number"
                          min={-90}
                          max={90}
                          step="any"
                          value={manualCoordinates.lat}
                          onChange={(event) =>
                            setManualCoordinate("lat", event.target.value)
                          }
                        />
                      </label>
                      <label>
                        Долгота
                        <input
                          type="number"
                          min={-180}
                          max={180}
                          step="any"
                          value={manualCoordinates.lon}
                          onChange={(event) =>
                            setManualCoordinate("lon", event.target.value)
                          }
                        />
                      </label>
                    </div>
                  )}
                  {picked && (
                    <button
                      className="primary-action"
                      disabled={busy}
                      onClick={() => void locate(picked)}
                    >
                      Сохранить выбранную точку
                    </button>
                  )}
                  {error && (
                    <p role="alert" className="form-error">
                      {error}
                    </p>
                  )}
                </details>
              )}
            </>
          )}
        </aside>
      </div>
    </section>
  );
}
