# Рисованный белый голубь

[`src/assets/memorial-dove-drawn.png`](../../src/assets/memorial-dove-drawn.png) — PNG RGBA 1254 × 1254, около 972 КиБ. Подготовлен встроенным **image_gen** 9 сентября 2026 года по предоставленному пользователем образцу рисованных белых голубей. Оригинальный альфа-канал сохранён; файл не перекрашивался и не обрезался. Трёхмерная модель и Three.js удалены из проекта.

Браузер использует два WebP, подготовленных из исходного PNG. Для полёта загружается [атлас 627 × 627](../../src/assets/memorial-dove-flight.webp) размером 174 КиБ. Для неподвижной птицы достаточно [одной позы 215 × 143](../../src/assets/memorial-dove-still.webp) размером 13 КиБ. При включённом уменьшении движения запрос атласа пропускается. Координаты фаз в SVG заданы в пикселях исходного PNG.

При открытии профиля умершего птица сразу начинает один пролёт от верхней строки ФИО вверх и влево через область портрета. Наведение не требуется, поведение одинаково на компьютере и телефоне. SVG-контейнер — 64 px. Абсолютное позиционирование не добавляет отступов между фото и ФИО или между строками. Касания проходят сквозь птицу.

После загрузки атласа `requestAnimationFrame` запускает восемь фаз взмаха с частотой около 14 кадров/с. Общая длительность — 1,9 секунды; CSS отвечает за плавную траекторию и исчезновение. Компонент `components/memorial-name.tsx` обновляется только при смене кадра, остальная карточка не подписана на анимацию. Положение рисунков совмещено по голове. По окончании и при закрытии карточки планирование кадров прекращается; повторные наведения не запускают пролёт. При открытии другого человека компонент создаётся заново.

При `prefers-reduced-motion: reduce` показывается сидящая птица. Переключение настройки во время пролёта немедленно останавливает движение. До загрузки изображения и после завершения пролёта SVG скрыт.

Перемещение от начальной до конечной точки линейное на протяжении всего пролёта: промежуточных ключевых кадров положения и повторных разгонов/торможений нет. Масштаб уменьшается равномерно относительно головы птицы, прозрачность меняется независимо от траектории. Взмахи крыльев сохраняют постоянный интервал 70 мс.

Подпись для средств доступности — «Светлая память». Возраст не служит основанием считать человека умершим: нужна записанная дата или место смерти.

## Запрос генерации

Использован встроенный инструмент, пользовательский образец передан как стилевой референс. CLI и внешний ключ API не применялись.

```text
Create a production-ready TRANSPARENT sprite sheet for a delicately hand-drawn animated WHITE DOVE, using the supplied image ONLY as a style and bird anatomy reference. Style: beautiful traditional hand-drawn Japanese animation, clean fine warm-gray pencil/ink contours, pure ivory-white feathers, pale cool-gray cel shadows, natural pigeon anatomy and small dark eye, elegant individual flight feathers. No 3D look, no polygons, no toy, no chunky icon, no blue sky, no clouds. This is for a subtle memorial bird perched on a 76px portrait then flying away. EXACTLY a 3 by 3 evenly spaced grid of 9 square cells, square sheet, ideally 1536x1536. Genuine transparent alpha background throughout; no painted checkerboard. No text, numbering, grid lines or separators. Each cell contains the SAME SINGLE bird, identical scale and head/body position facing RIGHT in a slightly three-quarter SIDE VIEW. Bird breast centered at x=50% y=56% of EVERY cell. Body including head/tail spans about 52% cell width; open wings fit completely inside 90% cell bounds. Do not crop wings. CELL 1 (top left): calm perched bird with wings fully folded, tiny pale pink feet at y=76%, alert natural white pigeon. CELLS 2 through 9 in reading order: EIGHT consecutive animation drawings covering ONE COMPLETE natural wingbeat cycle of the SAME bird in flight, suitable to loop seamlessly. 2: wings high at full upstroke; 3: wings 45 degrees above horizontal beginning power downstroke; 4: wings extended horizontally; 5: wings 45 degrees below horizontal; 6: wings at full downstroke; 7: wings partially folded recovering upward below horizontal; 8: wings partly folded passing horizontal on upstroke; 9: wings unfolding 45 degrees above horizontal approaching the first flight pose. Flight feet tucked. Keep each bird head, eye, beak, tail, torso SAME position and size in all 8 flight frames; only anatomically articulated wings and slight feather overlap vary. Delicate graceful shapes and convincing overlapping feathers similar to the reference. All 9 birds fully isolated on real transparent background.
```
