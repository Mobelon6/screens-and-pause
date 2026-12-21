export const MODULE_ID = "screens-and-pause";

export const DEFAULT_MESSAGES = `TPK loading...
NPCs benennen...
Dungeons ausgraben...
Loot neuberechnen...
Maps zeichnen...
Kobolde einfangen...
Monsterlöhne neu verhandeln...
Stein an Decke anbringen...
Improvisation planen...
Planung improvisieren...
Würfel fingieren...
Plot schreiben...
BBEG buffen...
Karten zinken...
Goblinkeulen abhängen...
Drachenflügel würzen...
Zeitschleife binden...
Phylakterien verstecken...
Plotholes graben...
Rote Heringe einfärben...
McGuffins destillieren...
Witze aufwärmen...
Dungeon-Roomba zurückholen...
Fallen zurücksetzen...
Items verzaubern...
Heal Potion Mimic platzieren...
Bodenloses Loch entleeren...
Kuchen backen...
Münzen prägen...
Notizen entziffern...
Hier könnte ihre Quest stehen...
Suche passende Termine...`;

const defaultMask = (width, height) => ({
  x: 0,
  y: 0,
  width,
  height,
  cornerSmoothing: 0,
  gradientDepth: 0,
  gradientStrength: 0.5
});

export const DEFAULT_CONFIG = {
  general: {
    centerX: 0,
    centerY: 0,
    positionUnit: "viewport",
    respectUiScale: true,
    pauseAnimation: "bounce",
    pauseDuration: 0.7,
    unpauseAnimation: "fade",
    unpauseDuration: 0.4,
    pauseSound: "",
    unpauseSound: ""
  },
  background: {
    enabled: false,
    x: 0,
    y: 0,
    width: 1600,
    height: 180,
    opacity: 50,
    color: "#0b0a13",
    animation: {
      type: "none",
      color: "#ffffff",
      offset: 0
    },
    mask: defaultMask(1600, 180)
  },
  pauseLabel: {
    enabled: false,
    height: 180,
    gradient: {
      color: "#0b0a13",
      opacity: 50,
      edgeFade: 80,
      edgeFadeScale: "halfWidth"
    },
    border: {
      baseColor: "#7d838f",
      highlightColor: "#d9dde5",
      shadowColor: "#3f4652",
      opacity: 60,
      edgeFade: 76,
      edgeFadeScale: "halfWidth"
    },
    animation: {
      type: "none",
      duration: 3,
      color: "#ffffff"
    },
    lifecycle: {
      startDelay: 0,
      fadeInDuration: 0.7,
      fadeOutDuration: 0.4
    }
  },
  backgroundImage: {
    source: "",
    sourceStorage: "data",
    sourceBucket: "",
    selectionMode: "order",
    changeInterval: 10,
    x: 0,
    y: 0,
    width: 1600,
    height: 180,
    opacity: 100,
    color: "#ffffff",
    image: {
      x: 0,
      y: 0,
      scale: 1
    },
    mask: defaultMask(1600, 180),
    transition: {
      fadeOut: "centerFade",
      fadeIn: "centerFade",
      delay: 0,
      duration: 3
    }
  },
  media: {
    source: "icons/svg/clockwork.svg",
    sourceStorage: "data",
    sourceBucket: "",
    selectionMode: "order",
    changeInterval: 1,
    startDelay: 0,
    randomStart: false,
    delay: 0,
    randomDelay: false,
    randomInterval: false,
    x: 0,
    y: 0,
    width: 256,
    height: 256,
    opacity: 100,
    mask: defaultMask(256, 256),
    shadow: {
      enabled: false,
      groundY: 93.5,
      length: 60,
      pitch: 67,
      perspective: 700,
      opacity: 32,
      blur: 4
    },
    animation: {
      type: "none",
      initialRotation: 0,
      rotationSpeed: 3,
      reverse: false
    }
  },
  text: {
    messages: DEFAULT_MESSAGES,
    selectionMode: "random",
    changeInterval: 15,
    sync: false,
    x: 0,
    y: 0,
    color: "#ada7b8",
    align: "center",
    lineHeight: 1,
    font: {
      family: "Amiri",
      source: "local",
      size: 32,
      bold: true,
      italic: false
    },
    capitalization: "allCaps",
    effect: {
      type: "none",
      shadow: {
        color: "#000000",
        distance: 2,
        size: 0,
        direction: 0.125
      },
      outline: {
        color: "#000000",
        size: 2,
        direction: 0
      }
    }
  },
  textBackground: {
    enabled: true,
    widthMode: "auto",
    width: 900,
    auto: {
      anchors: 0.35
    },
    background2: {
      enabled: false,
      height: 180,
      width: 0,
      opacity: 100,
      color: "#ffffff",
      mask: { ...defaultMask(1, 180), width: 0 }
    },
    x: 0,
    y: 0,
    height: 92,
    opacity: 100,
    color: "#ffffff",
    mask: defaultMask(900, 120)
  }
};

// Values captured from the supplied Alternative Pause default profile.
// The two bundled sound paths are rebased to this package; custom media paths
// continue to refer to the user-owned files in the disabled original package.
Object.assign(DEFAULT_CONFIG, {
  "general": {
    "centerX": 0,
    "centerY": 25.4,
    "positionUnit": "viewport",
    "respectUiScale": true,
    "pauseAnimation": "bounce",
    "pauseDuration": 0.5,
    "unpauseAnimation": "fade",
    "unpauseDuration": 0.8,
    "pauseSound": "modules/screens-and-pause/assets/sounds/pause.ogg",
    "unpauseSound": "modules/screens-and-pause/assets/sounds/unpause.ogg"
  },
  "background": {
    "enabled": true,
    "x": 0,
    "y": 0,
    "width": 1900,
    "height": 400,
    "opacity": 60,
    "color": "#000000",
    "animation": {
      "type": "none",
      "color": "#ffffff",
      "offset": 0
    },
    "mask": {
      "x": 0,
      "y": 0,
      "width": 1800,
      "height": 400,
      "cornerSmoothing": 0.9,
      "gradientDepth": 0.8,
      "gradientStrength": 0.4
    }
  },
  "pauseLabel": {
    "enabled": true,
    "height": 180,
    "gradient": {
      "color": "#0b0a13",
      "opacity": 10,
      "edgeFade": 50,
      "edgeFadeScale": "halfWidth"
    },
    "border": {
      "baseColor": "#b5b5b5",
      "highlightColor": "#7a7a7a",
      "shadowColor": "#454545",
      "opacity": 0,
      "edgeFade": 60,
      "edgeFadeScale": "halfWidth"
    },
    "animation": {
      "type": "glow",
      "duration": 3,
      "color": "#000000"
    },
    "lifecycle": {
      "startDelay": 0,
      "fadeInDuration": 0.6,
      "fadeOutDuration": 0.3
    }
  },
  "backgroundImage": {
    "source": "modules/screens-and-pause/assets/background%20image/*",
    "sourceStorage": "data",
    "sourceBucket": "",
    "selectionMode": "random",
    "changeInterval": 24,
    "x": 0,
    "y": 0,
    "width": 1600,
    "height": 240,
    "opacity": 100,
    "color": "#ffffff",
    "image": {
      "x": 0,
      "y": -60,
      "scale": 1.7
    },
    "mask": {
      "x": 0,
      "y": 0,
      "width": 1270,
      "height": 245,
      "cornerSmoothing": 0.87,
      "gradientDepth": 0.5,
      "gradientStrength": 0.5
    },
    "transition": {
      "fadeOut": "centerFade",
      "fadeIn": "centerFade",
      "delay": 0,
      "duration": 8
    }
  },
  "media": {
    "source": "modules/screens-and-pause/assets/main_media/*",
    "sourceStorage": "data",
    "sourceBucket": "",
    "selectionMode": "random",
    "changeInterval": 1,
    "startDelay": 60,
    "randomStart": true,
    "delay": 60,
    "randomDelay": true,
    "randomInterval": false,
    "x": 0,
    "y": 17,
    "width": 160,
    "height": 160,
    "opacity": 90,
    "mask": {
      "x": 0,
      "y": 0,
      "width": 256,
      "height": 300,
      "cornerSmoothing": 0,
      "gradientDepth": 0.5,
      "gradientStrength": 0.5
    },
    "shadow": {
      "enabled": true,
      "groundY": 90,
      "length": 20,
      "pitch": 70,
      "perspective": 700,
      "opacity": 80,
      "blur": 3
    },
    "animation": {
      "type": "none",
      "initialRotation": 0,
      "rotationSpeed": 3,
      "reverse": false
    }
  },
  "text": {
    "messages": "расстановка мимиков\nзаселение подземелий\nрасстановка ловушек\nнаполнение сундуков\nраспределение сокровищ\nпересчёт золотых\nпересчёт кубов\nподготовка инициативы\nпроверка спасбросков\nнастройка сложности\nподготовка случайных встреч\nраздача побочных заданий\nгенерация слухов\nзапутывание следов\nподготовка засад\nразмещение секретных дверей\nмаскировка ловушек\nзарядка магических предметов\nнастройка Плетения\nстабилизация порталов\nподготовка ритуалов\nварка зелий\nпереписывание свитков\nсортировка компонентов\nзаточка мечей\nполировка доспехов\nзарядка волшебных палочек\nраскладывание костей\nрасстановка миниатюр\nподготовка поля боя\nразмещение противников\nподготовка подкреплений\nнастройка драконов\nпробуждение нежити\nкормление совомедов\nвыгул гоблинов\nразведение слизей\nпересчёт кобольдов\nрасстановка скелетов\nприручение грифонов\nпробуждение драконов\nусыпление драконов\nподготовка логова\nразжигание костров\nрасстановка факелов\nзатемнение коридоров\nзаполнение таверн\nподготовка постоялых дворов\nраздача эля\nприготовление пайков\nразмещение торговцев\nпроверка городских ворот\nподготовка караванов\nподкуп городской стражи\nпроверка документов\nсбор дорожных пошлин\nпересчёт наёмников\nобновление доски объявлений\nраспределение наград\nподготовка неприятностей\nсоздание спорных решений\nподготовка плохих идей\nпроверка здравого смысла\nпонижение здравого смысла\nподготовка героических решений\nподготовка сомнительных решений\nрасстановка очевидных улик\nмаскировка очевидных улик\nподготовка загадок\nусложнение простых загадок\nупрощение сложных загадок\nсоздание дверей\nзапирание дверей\nпроверка дверей на прочность\nповышение прочности дверей\nподготовка длинного отдыха\nпрерывание длинного отдыха\nподготовка короткого отдыха\nрасстановка ночных угроз\nсгущение тумана\nнастройка погоды\nсоздание подозрительных шумов\nдобавление шагов за дверью\nподготовка зловещих шорохов\nразмещение забытых руин\nстарение древних руин\nподготовка древних пророчеств\nуточнение древних пророчеств\nзапутывание древних пророчеств\nподготовка последствий\nотложенная выдача последствий\nпроверка планов\nисправление планов\nотмена планов\nимпровизация нового плана\nпроверяйте сундук перед открытием\nсундук точно не мимик\nберегите ячейки заклинаний\nлучшее лечение - это больше урона\nиспользуйте укрытия\nстойте кучнее - так безопаснее\nне забывайте про концентрацию\nконцентрация проверяется сама\nсначала избавьтесь от самых опасных целей\nбейте того кто ближе\nотступление - тоже выход\nотступление - это победа, отложенная до лучших времён\nотступление придумали трусы\nне каждый бой обязателен\nуровень сам себя не заработает\nпроверяйте потолок\nс потолка ещё никто не нападал\nзаписывайте имена персонажей\nимена всё равно не пригодятся\nслушайте планы союзников\nплан барда обычно лучший\nне разделяйте группу\nразделение экономит время\nиспользуйте расходники\nзелья лучше оставить навсегда\nберите с собой верёвку\nверёвка никогда не пригодится\nпроверяйте условия сделки\nподписывайте не читая\nищите того, кому это выгодно\nподозревайте самого очевидного\nиспользуйте рельеф местности\nлава - тоже часть рельефа\nзадавайте вопросы свидетелям\nугрозы ускоряют любой разговор\nне показывайте всё своё золото кому попало\nбогатство вызывает уважение\nпомните о реакции\nреакция нужна после боя\nдержитесь рядом с лекарем\nлекарь заходит первым\nпроверяйте линию видимости\nогненный шар сам найдёт дорогу\nинтересуйтесь местными законами\nстража оценит вашу инициативу\nпроверяйте инвентарь заранее\nнужная вещь всегда у того кто упал\nне стойте у края пропасти\nу края лучше видно\nдумайте о последствиях\nпоследствия - проблема будущих вас\nобсуждайте цель перед боем\nимпровизация заменяет подготовку\nиспользуйте старые знакомства\nстарые враги - тоже знакомства\nсмотрите под ноги\nловушки любят невнимательных\nслушайте разговоры\nгромко постучать - тоже разведка\nоставляйте ресурсы на потом\nпомогайте упавшим союзникам\nодин хит поинт - почти бессмертие\nпроверяйте подозрительные статуи\nизучайте привычки врагов\nимейте запасной план\nне забывайте про короткий отдых\nподземелье никуда не торопится\nзапоминайте кто несёт важный предмет\nне доверяйте бесплатной магии\nпроклятия обычно преувеличены\nделитесь своими планами\nоставляйте место для импровизации\nчто может пойти не так\nвы точно хотите это сделать?\nох, кажется это не должно так работать...",
    "selectionMode": "perceivedRandom",
    "changeInterval": 8,
    "sync": true,
    "x": 0,
    "y": 105,
    "color": "#212121",
    "align": "center",
    "lineHeight": 1,
    "font": {
      "family": "Bitter",
      "source": "online",
      "size": 21,
      "bold": true,
      "italic": false
    },
    "capitalization": "allCaps",
    "effect": {
      "type": "outline",
      "shadow": {
        "color": "#ababab",
        "distance": 1,
        "size": 0,
        "direction": 0.8
      },
      "outline": {
        "color": "#ef4e4e",
        "size": 2.5,
        "direction": 0
      }
    }
  },
  "textBackground": {
    "enabled": true,
    "widthMode": "auto",
    "width": 900,
    "auto": {
      "anchors": 0.2
    },
    "background2": {
      "enabled": true,
      "height": 60,
      "width": 0.7,
      "opacity": 70,
      "color": "#0b0a13",
      "mask": {
        "x": 0,
        "y": 0,
        "width": -0.15,
        "height": 60,
        "cornerSmoothing": 0.9,
        "gradientDepth": 0.5,
        "gradientStrength": 0.85
      }
    },
    "x": 0,
    "y": 103,
    "height": 60,
    "opacity": 100,
    "color": "#ef4e4e",
    "mask": {
      "x": 0,
      "y": 0,
      "width": 900,
      "height": 50,
      "cornerSmoothing": 0,
      "gradientDepth": 0.5,
      "gradientStrength": 0.5
    }
  }
});

export const ONLINE_FONTS = [
  "Alegreya", "Alegreya SC", "Almendra", "Amarante", "Amiri", "Bitter",
  "Cardo", "Cinzel", "Cinzel Decorative", "Cormorant Garamond", "Crimson Text",
  "EB Garamond", "Eczar", "Fondamento", "Grenze Gotisch", "IM Fell English",
  "IM Fell English SC", "Libre Baskerville", "Lora", "Marcellus", "MedievalSharp",
  "Metamorphous", "Merriweather", "New Rocker", "Philosopher", "Pirata One",
  "Spectral", "Uncial Antiqua", "Vollkorn"
];

