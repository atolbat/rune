# Теневая стратегия rune — лестница от слабых к продвинутым

Цель: акне, z-fighting и «дыхание» длины тени незаметны **на как можно меньших картах**.
Документ собран по научным работам и практикам движков (three.js, Babylon.js, Unity HDRP,
Unreal, Evergine, DirectX-techarts); каждая ступень помечена статусом для демо
`demo/shadows`. Состояние на 227i: реализованы L1–L3; проверено скриншот-лестницей,
что bias-класс артефактов умер уже на 512².

---

## Классификация проблем (артефакт → класс → лечится какой ступенью)

| Артефакт | Класс | Ступени |
| --- | --- | --- |
| Акне/полосы на поверхностях, почти параллельных лучу | bias-класс | L1 slope-bias, L2 normal-offset + front-cull, L7 (исчезает по построению) |
| Z-fighting на копланарных/грейзинг-поверхностях | bias-класс | L1, L2 |
| Отрыв тени от основания (peter-panning) | bias-класс (перелёт) | правильный масштаб L1+L2, L3 tight near/far |
| «Дыхание»/плавание длины тени при движении света | класс растра | L3 texel-snap (перенос), L4 фильтр, L9 темпоральное; вращение света — только L3(разрешение)/L4/L9 |
| Ступенчатые края (aliasing) | класс растра | L3 разрешение, L5 каскады (большие сцены), L6 warp, L4 фильтр |
| Жёсткие края без полутени | качество | L4 PCF-расширение, L8 PCSS, L7 VSM/MSM-blur |

---

## L0 — базис (уже есть в демо)

- Двухпроходная схема: depth-encoder в rgba16float → 3×3 PCF-сравнение в меш-проходе.
- Стабильный up-базис света (`lightOrthoVP(..., 0, 1, 0, ...)`) — растр не прыгает от смены up.
- Фиксированный ортофрустум ±16 вокруг сцены — «stable fit» в терминах Evergine:
  *«Stable (default) fits each cascade to a sphere around its slice, so texel size never changes»*.

## L1 — slope-scaled depth bias *(СДЕЛАНО, 227h)*

Градиент световой глубины по экрану (`dFdx/dFdy` — GL, `dpdx/dpdy` — WGSL), вынесенный за
ветку footprint-гарда, масштабирует допуск сравнения: `b = const + k·slope`.
- Механика: идентична hardware `glPolygonOffset`-slope («a large bias to a polygon that is
  viewed edge-on to the light direction, but not applying any bias to a polygon facing the
  light directly» — [MS DX-techarts]).
- Истоки: Kilgard, *Shadow Mapping with Today's OpenGL Hardware* (GDC 2001).
- Предел метода (честно): у slope-бias и константы общая болезнь — их надо калибровать
  под диапазон наклонов; Wyman & Kerzner, *Adaptive Depth Bias for Shadow Maps*
  (I3D 2014 / JCGT 3(4)): *«Both constant depth bias and slope scale depth bias suffer from
  shadow acne»* — их adaptive-bias читает распределение глубин в текселе и вычисляет
  смещение per-pixel. Это следующий шаг, если появятся наклоны вне диапазона 1.5.

## L2 — normal-offset + front-face culling *(СДЕЛАНО, 227i)*

1. **Normal-offset** (`u_mode2.x` ≈ 2 текселя в мировых единицах, масштабируется с
   разрешением карты): light-space позиция считается от точки, приподнятой по нормали —
   lookup скользит в сторону от полосы акне, а сравниваемая глубина сдвигается к свету.
   Это механизм three.js `LightShadow.normalBias` (*«Increasing this value can be used to
   reduce shadow acne»*) и Babylon.js NORMALBIAS. Правило Evergine: *«Bias is now applied
   in world space and measured in shadow map texels»* — масштаб с текселем делает
   настройку переносимой между разрешениями.
2. **Front-face culling в shadow-проходе** (`raster.cull: 'front'`): карта хранит выходные
   (задние) грани кастеров → приёмник сравнивается с глубиной ВЫХОДА луча из кастера.
   Само-акне земли умирает у источника (выходная глубина дальше поверхности), тени
   кастеров остаются. Caveat [MS DX-techarts]: у жёстких кромок разброс глубин мал,
   возможны гэпы у оснований — закрыт normal-offset'ом; визуально проверено кропом.
   Альтернативная формулировка трюка: learnopengl, *Shadow Mapping*.

## L3 — разрешение, fit, near/far *(СДЕЛАНО частично; дешёвое и главное)*

- **Разрешение**: 2048² (тексель 1.56 см) — амплитуда «дыхания» ±1 тексель; лестница
  2048→1024→512 (скриншоты в worklog 227i): акне не видно уже на 512², ступенчатость
  краёв растёт с размером текселя — это класс растра, bias-ярусы его не лечат.
- **Tight fit**: орто ±16 покрывает арену ±10 точно с запасом на расширяющиеся тени;
  уменьшение extent ≡ «каскад на ближнюю зону» — прямая покупка текселей без new pass.
- **Tight near/far**: 0.5..45 — диапазон глубины 44.5 единицы; по [MS DX-techarts]
  правильный способ — клип AABB сцены против 4 боковых плоскостей и взятие min/max Z
  (`ComputeNearAndFar` в CascadedShadowMaps11): ужатие до ~5..25 даёт ~2× плотность
  глубины → тот же bias в 2× больше тексельных допусков.
- **Texel-snap (перенос)**: округление min/max орто к сетке мировых-единиц-на-тексель
  [MS DX-techarts, «Moving the Light in Texel-Sized Increments»; Evergine: *«Each cascade
  is also snapped to the shadow map's texel grid»*]. Для демо N/A (фрустум фиксирован —
  нечего снэпить); становится обязательным, если центр орто начнёт следовать за камерой.
  Для **вращающегося** света снэпинг переноса не помогает — растр вращается; практике
  движков известна только маскировка (L4/L9) или более мелкий тексель (L3).

## L4 — фильтрация *(опционально, следующий дешёвый шаг)*

- Текущий 3×3 с radius 0.5 — узкий, поэтому ступени квантования видны.
- Rotated Poisson/Vogel disk (8–16 тапов) с per-pixel поворотом по хэшу: ступени
  превращаются в стационарный шум — субъективно мягче при том же разрешении; шум
  скрадывает и остаток «дыхания». Стоимость: +8..13 выборок в меш-проходе.
- Вариант «городской»: 2–3 тапа + рандом-поворот + один билатеральный проход сглаживания
  HDR-поверхности.

## L5 — каскады (CSM) *(для демо N/A; включать при больших сценах)*

Engel, *Cascaded Shadow Maps* (ShaderX5, 2006); NVIDIA SDK doc (R. Dimitrov);
параллельный вариант PSSM (Zhang et al. 2009); SDSM — каскады с fit по распределению
глубин сцены (Lauritzen et al., I3D 2010). Демо-сцена целиком помещается в один
ортокуб ±16 — каскады нечего делить; они окупаются, когда view-frustum далеко вылезает
за зону первого плана (отношение ближней/дальней зоны ≥ ~4×). Unity HDRP и Unreal
(виртуальные карты поверх каскадов) — референсы производства.

## L6 — warp-проекции *(N/A для ортосвета демо)*

LiSPSM (Wimmer, Scherzer, Purgathofer, EGSR 2004), PSM (Stamminger & Drettakis,
SIGGRAPH 2002), TSM, LogPSM (Lloyd et al. 2007). Дают плотность текселей у камеры без
каскадов, но деградируют в конфигурациях сцены [MS DX-techarts: *«Both techniques
degenerate to orthographic shadows in some scene configurations»*] — а у демо свет и
так ортографический: warp-степень равна нулю по построению.

## L7 — форматы глубины: VSM / MSM *(главный «продвинутый» кандидат для малых карт)*

- **Variance Shadow Maps** (Donnelly & Lauritzen, I3D 2006): карта хранит (depth, depth²)
  → неравенство Чебышёва даёт *вероятность* тени; линейная фильтрация + pre-blur
  (mipmap/SAT — GPU Gems 3 гл. 8) убирает акне **по построению** и разрешает широкий
  blur дёшево. Известная плата — light bleeding на перекрывающихся кастерах.
- **Moment Shadow Mapping** (Peters & Klein, I3D 2015; нелинейно-квантованный вариант
  HPG 2017): 4 момента = 4 числа → 16 слов; держит ~4 слоя глубины на тексель,
  light bleeding практически исчезает, качество на **512² сопоставимо с PCF на 2048²**
  — самый прямой ответ на запрос «проблемы незаметны на наименьших картах».
- Стоимость перехода: compare уходит из hardware-глубины в формулу моментов; pre-blur
  проход после depth-encoder'а; +память (rgba16float×2 для VSM, ~rgba32float×4 для MSM).
- Рекомендация: если после L4 на поле снова увидят ступени/дыхание на слабых девайсах —
  пилить MSM (это второй большой пайплайн, не параметр). VSM в демо (227j) показывает и
  плату честно: light bleeding на перекрывающихся кастерах — лечится именно MSM.

## L8 — мягкие тени: PCSS *(после L4/L7, по желанию)*

Fernando, *Percentage-Closer Soft Shadows* (NVIDIA 2005): поиск среднего блокера →
размер полутени → переменный радиус PCF; screen-space вариант SSPCSS (inria HAL).
Даёт физически правдоподобную полутень от точечного солнца, но мультитап ×3 стадии.

## L9 — темпоральное/стохастическое *(сильный кандидат для вращающегося солнца)*

- Filter-Adapted Spatio-Temporal Sampling (Donnelly et al., I3D 2024, arXiv 2310.15364):
  шум подстраивается под частоту сигнала и осредняется во времени.
- Adaptive temporal filtering (Schied et al., HPG 2018): градиентная оценка скорости
  сигнала → переменный коэффициент накопления.
- NVIDIA stochastic texture filtering (2024): стохастика выборок + фильтрация после
  шейдинга.
- Для вращающегося солнца темпоральная амортизация — единственный ярус, который
  лечит «дыхание» БЕЗ повышения разрешения: вращение генерирует стационарный шум,
  который накопление превращает в устойчивый полумягкий край. Цена: history-буфер
  HDR-размера + дизеринг + reprojection (камера демо вращается — репроекция обязательна).

## L10 — вне растровых карт *(горизонт)*

- Hardware RT (ray query): WebGPU пока не стандартизовал ray-tracing — вне стека rune.
- SDF-тени (как в UE для статической геометрии): меш → signed distance field → трассировка
  по SDF в шейдере; идеальны для мелких карт и статичных арен, но требуют офлайн-генерацию
  SDF на каждый меш и не дружат с динамикой.

---

## Итоговая матрица для демо

| Ярус | Статус | Что куплено | Цена |
| --- | --- | --- | --- |
| L1 slope-bias | ✅ 227h | грейзинг-акне без калибровочного маятника | 0 (dFdx уже есть) |
| L2 normal-offset + front-cull | ✅ 227i | акне умирает на 512² (скрин-лестница) | 0 |
| L3 разрешение/fit | ✅ 2048; fit/near-far — резерв | дыхание ±1 тексель | память/заполнение |
| L4 Vogel-PCF | ✅ 227j | ступени → per-pixel шум (12 тапов, golden angle) | +9 тапов vs 3×3 |
| L5 CSM | ✅ 227j | 3 каскада по фрустуму + texel-snap + атлас 2×2 + debug-раскраска | 3× draws, fit в JS |
| L7 VSM | ✅ 227j (MSM — следующий шаг) | акне по построению + широкий blur (сепарабельный, ping-pong) | light bleeding (фирменная плата VSM); MSM = 16 слов/тексель |
| L8 PCSS | ✅ 227j | blocker search → similar-triangles penumbra → переменный Vogel | +8 тапов поиск |
| L9 темпоральное | ✅ 227j (TAA-lite) | шум осредняется, края держит neighborhood clamp | history ×2 + репроекция |
| L6 warp | ⛔ N/A | — | свет орто по построению |
| L10 RT/SDF | ⏸ горизонт | — | WebGPU RT нет; SDF = офлайн-пайплайн |

## Как увидеть в демо

`demo/shadows` — переключатель кнопками внизу экрана или URL-параметрами:
`?tech=pcf|pcss|vsm|csm` · `&taa=1` (темпоральный оверлей поверх любой техники) ·
`&debug=cascade` (красная/зелёная/синяя раскраска каскадов) · `&boxes=N` (плотность сцены) ·
`&q=low|high|auto` (ярус качества). Все варианты на обоих бэкендах (WebGL2 / WebGPU);
WGSL-аудит компилирует активный набор шейдеров каждой техники (shadow + mesh + compose +
blur/resolve).

## Производительность (227k)

Филд-лог с телефона (360×664 @ DPR 3, Android) поймал три вещи, все закрыты:
- **Кнопки не переключали техники** — TECH был module-const: 7 ре-бутов подряд все tech=pcf,
  параметры копились только в URL до полной перезагрузки. Теперь состояние мутабельно,
  клик реально меняет технику (видно в boot-строке лога).
- **Ярус качества**: auto → low на coarse-pointer/малых экранах: shadow 1024² (вместо 2048²),
  HDR 600² (вместо 900²), DPR-кэп 1.5 (кит: options.dpr / setDpr — Task 216) вместо полного
  DPR 3. Фрагментная работа падает в разы (compose/resolve живут на canvas-разрешении).
  Desktop и `?q=high` — прежний полный ярус.
- **Отрыв тени у контакта**: нормальный offset 2 текселя приподнимал lookup земли на ~3 см —
  точка выезжала за силуэт тени у ножки (лит-лайн). Offset 2→1 тексель + константный bias
  0.002→0.0006 (front-cull уже владеет акне; жирный bias сам питер-пэннит край).
- **227m — корневые фиксы** (шторм, чёрный квад, лит-лайн, CSM-дрожь): (1) шторм
  `null (reading 'record')` — frame-callback старого рендерера читал ЖИВОЙ module-TECH:
  клик менял ветку мгновенно, старый цикл входил в неё со СВОИМИ null-командами;
  снапшот теперь closure-локальный в wire() (BOOT_TECH module-level переписывался
  следующим бутом — ту же гонку ловил клик-гейт); (2) чёрный квад на vsm+taa —
  ветка TAA вообще не записывала blur-пассы, меш сэмплл никогда не писанный blurB
  (WG zero-black) → весь footprint карты в тени; (3) лит-лайн — cap 0.0035 был в 6 раз
  больше безопасного: const 0.0002 · slope 0.3 · cap 0.0012 + offset 0.5 текселя
  (метрика шва: 0/83 колонок); (4) CSM-дрожь — extent фита дышал с камерой →
  texel-size мерцал; extent теперь константный на сплит, снапится только центр;
  (5) VSM: blur-шаг 1.5 (был 2.5 ≈ 20-тексельное ядро) + Chebyshev²; (6) PCSS
  диаметр 0.28; (7) кэш-баст ?v=228 — 227l доходил до телефона частично.
  Новый гейт CLICKS=1: 8 быстрых кликов по кнопкам на WG → 0 storm-ошибок,
  буты по цепочке, тёмного квада нет.
- **227l — второй заход по филд-логу** (lit-лайн остался, блюр удвоился на low, CSM-шов,
  GPU-штормы): (1) лит-лайн оказался НЕ только offset — slope-bias без капа взрывался у
  силуэта (градиент глубины приемника на касательных лучах) → `b = min(z + x·slope, 0.0035)`
  на всех 4 сайтах; (2) все радиусы фильтров (Vogel, PCSS-поиск, полутень, VSM-blur) были
  в текселях → на low удваивались в мире → `u_mode.y` пиннится к 1/2048 + blur-step
  мировой; (3) CSM-шов: fit- AABB соседей сходились встык — refine у границы читал
  out-of-bounds → lit → margin 2 текселя (перекрытие); (4) GPU-штормы `null (reading
  'record')`: ~30 бутов без renderer.dispose() текли устройствами WG → dispose в teardown
  + цепочка бутов (мьютекс) вместо параллельных async.

## Источники

- Microsoft, *Common Techniques to Improve Shadow Depth Maps* —
  https://learn.microsoft.com/en-us/windows/win32/dxtecharts/common-techniques-to-improve-shadow-depth-maps
- Evergine, *Rethinking Shadows in Evergine* — https://evergine.com/shadow-rework
- three.js, `LightShadow.normalBias` — https://threejs.org/docs/#api/en/lights/shadows/LightShadow.normalBias
- Babylon.js, *Shadows* — https://doc.babylonjs.com/features/featuresDeepDive/lights/shadows
- Wyman, C. & Kerzner, E., *Adaptive Depth Bias for Shadow Maps* (I3D 2014 / JCGT) —
  http://cwyman.org/papers/i3d14_adaptiveBias.pdf · https://jcgt.org/published/0003/04/08/
- Kilgard, M., *Shadow Mapping with Today's OpenGL Hardware* (GDC 2001) —
  https://developer.download.nvidia.com/assets/gamedev/docs/GDC01_Shadows.pdf
- learnopengl, *Shadow Mapping* — https://learnopengl.com/Advanced-Lighting/Shadows/Shadow-Mapping
- Donnelly, W. & Lauritzen, A., *Variance Shadow Maps* (I3D 2006) —
  https://pierremezieres.github.io/site-co-master/references/vsm_paper.pdf
- Lauritzen, A., *Summed-Area Variance Shadow Maps* (GPU Gems 3, гл. 8) —
  https://developer.nvidia.com/gpugems/gpugems3/part-ii-light-and-shadows/chapter-8-summed-area-variance-shadow-maps
- Peters, C. & Klein, R., *Moment Shadow Mapping* (I3D 2015) —
  https://cg.informatik.uni-bonn.de/backend/v2/files/publications/peters-2015-moment/pdf/MomentShadowMapping.pdf
- Peters, C. & Klein, R., *Non-linearly Quantized Moment Shadow Maps* (HPG 2017) —
  https://dl.acm.org/doi/10.1145/3105762.3105775
- Fernando, R., *Percentage-Closer Soft Shadows* (NVIDIA 2005) —
  https://developer.download.nvidia.com/shaderlibrary/docs/shadow_PCSS.pdf
- *Screen-Space Percentage-Closer Soft Shadows* — https://inria.hal.science/inria-00536256v1/document
- Wimmer, M., Scherzer, D., Purgathofer, W., *Light Space Perspective Shadow Maps* (EGSR 2004) —
  https://www.cg.tuwien.ac.at/research/vr/lispsm/wimmer-egsr04-lispsm.pdf
- Dimitrov, R., *Cascaded Shadow Maps* (NVIDIA SDK) —
  https://developer.download.nvidia.com/SDK/10.5/opengl/src/cascaded_shadow_maps/doc/cascaded_shadow_maps.pdf
- Zhang, F. et al., *Parallel-Split Shadow Maps for Large-Scale Virtual Environments* —
  https://www.researchgate.net/publication/220805307_Parallel-split_shadow_maps_for_large-scale_virtual_environments
- Lauritzen, A. et al., *Sample Distribution Shadow Maps* (I3D 2010) —
  https://dl.acm.org/doi/10.1145/1944745.1944761
- Lloyd, D. B. et al., *Logarithmic Perspective Shadow Maps* (2007) —
  http://www.cs.unc.edu/techreports/07-005.pdf
- Donnelly, W. et al., *Filter-Adapted Spatio-Temporal Sampling for Real-Time Rendering* (I3D 2024) —
  https://arxiv.org/abs/2310.15364
- Schied, C. et al., *Gradient Estimation for Real-Time Adaptive Temporal Filtering* (HPG 2018) —
  https://cg.ivd.kit.edu/publications/2018/adaptive_temporal_filtering/adaptive_temporal_filtering.php
- NVIDIA, *Filtering After Shading with Stochastic Texture Filtering* (2024) —
  https://research.nvidia.com/labs/rtr/publication/pharr2024stochtex
- Unreal Engine, *Virtual Shadow Maps* —
  https://dev.epicgames.com/documentation/unreal-engine/virtual-shadow-maps-in-unreal-engine
- Unity HDRP, *Control shadow resolution and quality* —
  https://docs.unity3d.com/Packages/com.unity.render-pipelines.high-definition@17.1/manual/Shadow-Control.html
- Сообщество: texel-snap обсуждения —
  https://gamedev.net/forums/topic/588182-shadow-map-flickering-when-lights-move ·
  https://community.khronos.org/t/how-can-i-fix-shadow-edge-swimming-in-csm/64997
