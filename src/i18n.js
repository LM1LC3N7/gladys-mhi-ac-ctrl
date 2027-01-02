// -----------------------------------------------------------------------------
// Runtime texts (English and French): feature names, the status of the
// integration, the answers of the button and of the commands. None of them
// carries the user name nor the password of the broker.
// -----------------------------------------------------------------------------

import { LIMITS, TIMINGS } from './constants.js';

const PACKET_KB = Math.round(LIMITS.packetBytes / 1024);

const both = (en, fr) => ({ en, fr });
const same = (text) => both(text, text);
export const word = (text, language) => text[language] ?? text.en;

/** "45 s", "5 min", "2 h". */
export function age(ms) {
  const seconds = Math.max(1, Math.round(ms / 1000));
  if (seconds < 90) {
    return `${seconds} s`;
  }
  const minutes = Math.round(seconds / 60);
  return minutes < 60 ? `${minutes} min` : `${Math.round(minutes / 60)} h`;
}

export const DEVICE_NAME = (base) => both(`AC ${base}`, `Clim ${base}`);

/** Feature names, by key (src/constants.js FEATURES). */
export const FEATURE_NAMES = {
  binary: both('On/off', 'Marche/arrêt'),
  mode: both('Mode', 'Mode'),
  'target-temperature': both('Setpoint', 'Consigne'),
  'fan-speed': both('Fan speed', 'Ventilation'),
  'swing-vertical': both('Up/down vanes', 'Volets haut/bas'),
  'swing-horizontal': both('Left/right vanes', 'Volets gauche/droite'),
  'indoor-temperature': both('Room temperature', 'Température de la pièce'),
  'outdoor-temperature': both('Outdoor temperature', 'Température extérieure'),
  'probe-temperature': both('DS18x20 probe temperature', 'Température de la sonde DS18x20'),
  'error-code': both('Error code', "Code d'erreur"),
};

/** By payload of the board. */
export const MODE_NAMES = {
  Auto: both('Auto', 'Auto'),
  Cool: both('Cooling', 'Froid'),
  Heat: both('Heating', 'Chauffage'),
  Dry: both('Dry', 'Déshumidification'),
  Fan: both('Fan only', 'Ventilation'),
};
export const FAN_NAMES = {
  Auto: both('Auto', 'Auto'),
  1: both('Speed 1', 'Vitesse 1'),
  2: both('Speed 2', 'Vitesse 2'),
  3: both('Speed 3', 'Vitesse 3'),
  4: both('Speed 4', 'Vitesse 4'),
};
const SWING = both('Swing', 'Balayage');
const position = (n) => same(`Position ${n}`);
export const SWING_V_NAMES = {
  Swing: SWING,
  ...Object.fromEntries([1, 2, 3, 4].map((n) => [n, position(n)])),
};
export const SWING_H_NAMES = {
  Swing: SWING,
  ...Object.fromEntries([1, 2, 3, 4, 5, 6, 7].map((n) => [n, position(n)])),
};

export const ERROR_TEXTS = {
  none: both('No error', 'Aucune erreur'),
  code: (code) => both(`Error ${code}`, `Erreur ${code}`),
};

const PROBLEMS = {
  empty: both(
    'Type the address of the MQTT broker your MHI-AC-Ctrl board publishes to.',
    "Saisissez l'adresse du broker MQTT où publie votre carte MHI-AC-Ctrl.",
  ),
  invalid: both(
    'The broker address is not valid: an IP address or a name, or mqtt://address:port, mqtts://address:port.',
    "L'adresse du broker n'est pas valide : une adresse IP ou un nom, ou mqtt://adresse:port, mqtts://adresse:port.",
  ),
  credentials: both(
    'Type the user name and the password in their own fields, not in the broker address.',
    "Saisissez l'utilisateur et le mot de passe dans leurs champs, pas dans l'adresse du broker.",
  ),
  no_topic: both(
    'Type the topic prefix of at least one board (MHI-AC-Ctrl by default).',
    "Saisissez le préfixe des sujets d'au moins une carte (MHI-AC-Ctrl par défaut).",
  ),
  too_many: both(
    `Too many topic prefixes: ${LIMITS.units} at most.`,
    `Trop de préfixes de sujets : ${LIMITS.units} au plus.`,
  ),
  topic: both(
    `A topic prefix is not valid: exactly the one of the firmware, without + nor #, ${LIMITS.prefix} characters at most.`,
    `Un préfixe de sujets n'est pas valide : exactement celui du micrologiciel, sans + ni #, ${LIMITS.prefix} caractères au plus.`,
  ),
  control: both(
    'The user name or the password holds a line break or a control character.',
    "L'utilisateur ou le mot de passe contient un retour à la ligne ou un caractère de contrôle.",
  ),
  password_without_user: both(
    'A password without a user name: type the user name of the broker too.',
    "Un mot de passe sans utilisateur : saisissez aussi l'utilisateur du broker.",
  ),
};

/** "a, b, c and 2 more": the status stays short. */
function names(list, more) {
  const shown = list.slice(0, 4).join(', ');
  return list.length > 4 ? `${shown} ${more(list.length - 4)}` : shown;
}
const listed = (list) => [
  names(list, (n) => `and ${n} more`),
  names(list, (n) => `et ${n} de plus`),
];

const KEPT = age(TIMINGS.offKeep);

/** Status texts (multi-language objects for setConnectionStatus). */
export const T = {
  /**
   * `message`, after the offs that did not succeed: the only place where Gladys
   * shows it. [{ base, left: it may have left, open: it may still be sent }]
   */
  withOffs: (offs, message) => {
    const en = [];
    const fr = [];
    const add = (left, open, textEn, textFr) => {
      const bases = offs.filter((o) => o.left === left && o.open === open).map((o) => o.base);
      if (bases.length > 0) {
        const [a, b] = listed(bases);
        en.push(textEn(a));
        fr.push(textFr(b));
      }
    };
    add(
      false,
      true,
      (n) => `OFF NOT SENT to: ${n}. Sent if the connection comes back within ${KEPT}.`,
      (n) => `ARRÊT NON ENVOYÉ à : ${n}. Envoyé si la connexion revient sous ${KEPT}.`,
    );
    add(
      false,
      false,
      (n) => `OFF NOT SENT to: ${n}. Turn it off again.`,
      (n) => `ARRÊT NON ENVOYÉ à : ${n}. Recommencez.`,
    );
    for (const open of [true, false]) {
      add(
        true,
        open,
        (n) => `OFF NOT CONFIRMED: ${n}. Check the air conditioner.`,
        (n) => `ARRÊT NON CONFIRMÉ : ${n}. Vérifiez le climatiseur.`,
      );
    }
    return en.length === 0
      ? message
      : both([...en, message.en].join(' '), [...fr, message.fr].join(' '));
  },
  problem: (key) => PROBLEMS[key] ?? PROBLEMS.invalid,
  configUnread: (wait) =>
    both(
      `The configuration could not be read from Gladys: next try in ${wait}.`,
      `La configuration n'a pas pu être lue dans Gladys : nouvel essai dans ${wait}.`,
    ),
  connecting: both('Connecting to the MQTT broker...', 'Connexion au broker MQTT...'),
  unreachable: (reason, wait = '10 s') =>
    both(
      `MQTT broker unreachable (${reason}): next try in ${wait}.`,
      `Broker MQTT injoignable (${reason}) : nouvel essai dans ${wait}.`,
    ),
  lost: both(
    'Connection to the MQTT broker lost: reconnecting.',
    'Connexion au broker MQTT perdue : reconnexion.',
  ),
  refused: (reason) =>
    both(
      `The MQTT broker refused the connection (${reason}): stopped, no new try. Correct the user name and the password, or press "Test the connection".`,
      `Le broker MQTT a refusé la connexion (${reason}) : arrêté, aucun nouvel essai. Corrigez l'utilisateur et le mot de passe, ou appuyez sur « Tester la connexion ».`,
    ),
  stopped: both(
    'Stopped: the MQTT broker refused these credentials. Correct the user name and the password, or press "Test the connection".',
    "Arrêté : le broker MQTT a refusé ces identifiants. Corrigez l'utilisateur et le mot de passe, ou appuyez sur « Tester la connexion ».",
  ),
  unanswered: (wait) =>
    both(
      `The MQTT broker closed the connection twice without answering: next try in ${wait}, or press "Test the connection".`,
      `Le broker MQTT a fermé la connexion deux fois sans répondre : nouvel essai dans ${wait}, ou appuyez sur « Tester la connexion ».`,
    ),
  /** Connected to the broker: how many units send, and what is wrong with the others. */
  state: ({ online, total, gone, quiet, unheard, waiting, protocol3 }) => {
    const en = [
      online > 0
        ? `Connected: ${online} of ${total} air conditioner(s) read.`
        : 'Connected to the broker, no current value yet.',
    ];
    const fr = [
      online > 0
        ? `Connecté : ${online} climatiseur(s) lu(s) sur ${total}.`
        : 'Connecté au broker, aucune valeur actuelle pour le moment.',
    ];
    const add = (list, textEn, textFr) => {
      if (list.length > 0) {
        const [a, b] = listed(list);
        en.push(textEn(a));
        fr.push(textFr(b));
      }
    };
    add(
      gone,
      (n) => `Board offline: ${n}.`,
      (n) => `Carte hors ligne : ${n}.`,
    );
    add(
      quiet,
      (n) => `Waiting for the next value of: ${n} (the board only sends changes).`,
      (n) => `En attente de la prochaine valeur de : ${n} (la carte n'envoie que les changements).`,
    );
    if (!waiting) {
      add(
        unheard,
        (n) => `Nothing received from: ${n}. Check the topic prefix (case matters).`,
        (n) => `Rien reçu de : ${n}. Vérifiez le préfixe des sujets (majuscules comprises).`,
      );
    }
    if (protocol3) {
      en.push(
        `The broker speaks MQTT 3.1.1 only: messages over ${PACKET_KB} KB cut the connection, and it can not say that a board is not listening.`,
      );
      fr.push(
        `Le broker ne parle que MQTT 3.1.1 : un message de plus de ${PACKET_KB} Ko coupe la connexion, et il ne peut pas dire qu'une carte n'écoute pas.`,
      );
    }
    return both(en.join(' '), fr.join(' '));
  },
};

const HEARD = {
  live: both('sending', 'envoie ses valeurs'),
  announced: both(
    'board said to be connected, no new value during the test',
    'carte annoncée connectée, aucune nouvelle valeur pendant le test',
  ),
  gone: both('board offline', 'carte hors ligne'),
  heard: both(
    'only old values kept by the broker',
    "seulement d'anciennes valeurs gardées par le broker",
  ),
  none: both('nothing received, check the topic prefix', 'rien reçu, vérifiez le préfixe'),
};

/** Answers of the "Test the connection" button. */
export const TEST = {
  tooSoon: both(
    'Wait a few seconds between two tests.',
    'Attendez quelques secondes entre deux tests.',
  ),
  failed: (reason) =>
    both(`MQTT broker unreachable: ${reason}.`, `Broker MQTT injoignable : ${reason}.`),
  refused: (reason) =>
    both(
      `The broker refused the connection: ${reason}. Check the user name and the password.`,
      `Le broker a refusé la connexion : ${reason}. Vérifiez l'utilisateur et le mot de passe.`,
    ),
  /** [[base, 'live' | 'announced' | 'gone' | 'heard' | undefined]] */
  ok: (units) =>
    both(
      `Connected to the broker. ${units.map(([base, h]) => `${base}: ${HEARD[h ?? 'none'].en}`).join('; ')}.`,
      `Connecté au broker. ${units.map(([base, h]) => `${base} : ${HEARD[h ?? 'none'].fr}`).join(' ; ')}.`,
    ),
};

/** The errors a command answers to Gladys: always whether it left. */
export const ERRORS = {
  readOnly: both('This feature is read only.', 'Cette fonctionnalité est en lecture seule.'),
  disabled: both(
    'Commands are disabled (except off): turn on "Allow the commands" in the configuration of the integration. Not sent.',
    "Les commandes sont désactivées (sauf l'arrêt) : activez « Autoriser les commandes » dans la configuration de l'intégration. Non envoyée.",
  ),
  configUnread: both(
    'The configuration has not been read from Gladys yet: not sent. Try again in a few seconds.',
    "La configuration n'a pas encore été lue dans Gladys : non envoyée. Réessayez dans quelques secondes.",
  ),
  notConfigured: both(
    'The configuration of the integration is not complete: not sent.',
    "La configuration de l'intégration n'est pas complète : non envoyée.",
  ),
  unknownUnit: both(
    'The topic prefix of this air conditioner is no longer in the configuration: not sent.',
    "Le préfixe de ce climatiseur n'est plus dans la configuration : non envoyée.",
  ),
  badValue: both('Invalid value: not sent.', 'Valeur invalide : non envoyée.'),
  outOfRange: (min, max) =>
    both(
      `The setpoint must be between ${min} and ${max} °C: not sent.`,
      `La consigne doit être entre ${min} et ${max} °C : non envoyée.`,
    ),
  chooseMode: both(
    'The firmware of this board turns on by choosing a mode, and the last one is not known: choose a mode. Not sent.',
    "Le micrologiciel de cette carte s'allume par le choix d'un mode, et le dernier n'est pas connu : choisissez un mode. Non envoyée.",
  ),
  noBroker: both(
    'The MQTT broker is not reached: not sent.',
    "Le broker MQTT n'est pas joint : non envoyée.",
  ),
  brokerSilent: both(
    'The MQTT broker does not answer any more: not sent.',
    'Le broker MQTT ne répond plus : non envoyée.',
  ),
  refusedByBroker: both(
    'The MQTT broker refused the credentials of the integration: not sent.',
    "Le broker MQTT a refusé les identifiants de l'intégration : non envoyée.",
  ),
  boardGone: both('The board is offline: not sent.', 'La carte est hors ligne : non envoyée.'),
  boardUnheard: both(
    'Nothing received from this board since the connection to the broker: not sent.',
    'Rien reçu de cette carte depuis la connexion au broker : non envoyée.',
  ),
  nobody: both(
    'The board does not listen to the broker (offline): not applied.',
    "La carte n'écoute pas le broker (hors ligne) : non appliquée.",
  ),
  denied: (code) =>
    both(
      `The broker refused the message (code ${code}; check the rights of the user on the set/ topics): not applied.`,
      `Le broker a refusé le message (code ${code} ; vérifiez les droits de l'utilisateur sur les sujets set/) : non appliquée.`,
    ),
  lost: both(
    'The connection to the broker was lost while sending: maybe sent, not confirmed. Check the air conditioner.',
    "La connexion au broker a été perdue pendant l'envoi : peut-être envoyée, pas confirmée. Vérifiez le climatiseur.",
  ),
  unanswered: both(
    'The broker did not acknowledge the command: not confirmed. The connection was closed so that it does not leave later. Check the air conditioner.',
    "Le broker n'a pas accusé réception de la commande : pas confirmée. La connexion a été coupée pour qu'elle ne parte pas plus tard. Vérifiez le climatiseur.",
  ),
  /** What happened to an off, and whether it may still be sent. */
  off: (text, open) =>
    open
      ? both(
          `${text.en} Off is sent again if the connection (of Gladys or of the board) comes back within ${KEPT}.`,
          `${text.fr} L'arrêt est renvoyé si la connexion (de Gladys ou de la carte) revient sous ${KEPT}.`,
        )
      : text,
  replaced: both(
    'Sent, then replaced by a newer command.',
    'Envoyée, puis remplacée par une commande plus récente.',
  ),
  replacedUnsent: both(
    'Replaced by a newer command: not sent.',
    'Remplacée par une commande plus récente : non envoyée.',
  ),
  boardReply: (reply) =>
    both(
      `Sent, but the board answered "${reply}": probably not applied.`,
      `Envoyée, mais la carte a répondu « ${reply} » : probablement pas appliquée.`,
    ),
  unconfirmed: both(
    'Sent, not confirmed yet: the board did not publish the new state in time. Check the air conditioner in a few seconds.',
    "Envoyée, pas encore confirmée : la carte n'a pas publié le nouvel état à temps. Vérifiez le climatiseur dans quelques secondes.",
  ),
};
