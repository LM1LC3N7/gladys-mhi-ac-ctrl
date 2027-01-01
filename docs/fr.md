# MHI-AC-Ctrl (climatiseurs Mitsubishi Heavy)

Affiche et commande dans Gladys un climatiseur **Mitsubishi Heavy Industries**
dans lequel une carte **MHI-AC-Ctrl** est déjà installée, par **votre broker
MQTT**.

**Jamais testé avec un vrai climatiseur** : l'intégration a été écrite d'après
la documentation et le code source du projet, et essayée avec une carte
simulée. Vos retours sont les bienvenus sur le forum de Gladys.

## Pour qui ?

- **Cette intégration** : vous avez une carte
  [MHI-AC-Ctrl](https://github.com/absalom-muc/MHI-AC-Ctrl), un projet libre à
  base d'ESP8266 à assembler soi-même et raccordé à l'intérieur de l'unité
  intérieure.
- **[Mitsubishi Heavy WF-RAC](https://github.com/LM1LC3N7/gladys-mitsubishi-wfrac)** :
  vous avez l'adaptateur Wi-Fi officiel WF-RAC (application Smart M-Air).
- Ni l'une ni l'autre pour un climatiseur Mitsubishi **Electric** : utilisez
  MELCloud.

La carte n'est **pas un produit Mitsubishi Heavy Industries**. Elle se raccorde
à l'intérieur de l'appareil : son projet prévient que l'ouvrir doit être fait
par un professionnel qualifié (risque de fuite d'eau, de choc électrique ou
d'incendie). Cette page ne donne aucun conseil de montage ; voyez la
documentation du projet, et pensez à la garantie de votre climatiseur.

## Ce qu'il faut

1. **Un broker MQTT à vous** (Mosquitto, par exemple), joignable par la carte et
   par Gladys.
2. Une carte MHI-AC-Ctrl qui marche, avec l'adresse de ce broker dans son
   micrologiciel (`MQTT_SERVER`). Les textes des sujets et des valeurs doivent
   être ceux d'origine (`MHI-AC-Ctrl.h` non modifié). Le portage ESPHome utilise
   d'autres sujets : il n'est pas pris en charge.

## Réglages

- **Adresse du broker MQTT** : `192.168.1.20`, ou `mqtts://adresse:8883` en TLS.
- **Utilisateur** et **mot de passe** du broker, s'il en demande. Le mot de passe
  est gardé par Gladys dans sa base, jamais réaffiché, envoyé seulement à votre
  broker.
- **Préfixes des sujets des cartes** : le `MQTT_PREFIX` de chaque
  micrologiciel, `MHI-AC-Ctrl` par défaut. Avec plusieurs climatiseurs, séparez
  les préfixes par des virgules (16 au plus). Les majuscules comptent.
- **Autoriser les commandes** : désactivé par défaut (voir plus bas).

Enregistrez, puis ajoutez les climatiseurs depuis l'onglet **Découverte**.
Un climatiseur y apparaît dès que le broker a quelque chose de sa carte.

Un appareil est reconnu par son préfixe : changer le préfixe crée un autre
appareil ; changer de broker ou d'adresse, non.

## Fonctionnalités

| Dans Gladys                                                   | Sujet de la carte | Commande |
| ------------------------------------------------------------- | ----------------- | -------- |
| Marche/arrêt                                                  | `Power`           | oui      |
| Mode (auto, froid, chauffage, déshumidification, ventilation) | `Mode`            | oui      |
| Consigne, 18 à 30 °C                                          | `Tsetpoint`       | oui      |
| Ventilation (auto, 4 vitesses)                                | `Fan`             | oui      |
| Volets haut/bas (4 positions, balayage)                       | `Vanes`           | oui      |
| Volets gauche/droite (7 positions, balayage)                  | `VanesLR`         | oui      |
| Température de la pièce                                       | `Troom`           |          |
| Température extérieure                                        | `OpData/OUTDOOR`  |          |
| Sonde DS18x20 de la carte                                     | `Tds1820`         |          |
| Code d'erreur                                                 | `Errorcode`       |          |

Les volets gauche/droite, la température extérieure et la sonde
n'apparaissent que si la carte les publie (les premiers demandent l'option
`USE_EXTENDED_FRAME_SIZE` du micrologiciel).

**Code d'erreur** : « Aucune erreur », ou le numéro donné par la carte. Selon
le projet, l'erreur 1 apparaît quand la carte n'a pas parlé au climatiseur
pendant 2 minutes (Wi-Fi ou broker perdu, par exemple) : le climatiseur s'arrête
alors de lui-même. Pour les autres numéros, voyez la notice de votre appareil.

## Commandes

Sans l'option **Autoriser les commandes**, Gladys n'envoie rien, **sauf
l'arrêt** (les cas où il ne part pas sont listés plus bas).

- Chaque commande part **une seule fois**. Elle n'est jamais renvoyée toute
  seule, ni au démarrage, ni après une reconnexion.
- Elle est réussie quand la carte publie le nouvel état (ou, si le climatiseur
  était déjà dans cet état, quand le broker a pris le message). Sinon, le message
  d'erreur dit si elle est partie : « non envoyée », « non appliquée » (la carte
  n'écoute pas) ou « envoyée, sans confirmation ». Dans ce dernier cas,
  regardez le climatiseur.
- L'état affiché vient toujours de la carte, pas de la commande.
- **L'arrêt** part même si la carte est annoncée hors ligne, et relance tout
  de suite la connexion au broker si elle est coupée. Il ne part pas si le
  broker reste injoignable, s'il a refusé vos identifiants, si la configuration
  n'est pas lue ou pas valide, ou si le préfixe n'est plus configuré. Il n'est
  **pas gardé pour plus tard** : Gladys dit « non envoyée », à vous de
  recommencer.
- Une consigne hors de 18 à 30 °C est refusée. Le climatiseur ne connaît que
  les degrés entiers : 20,5 °C devient 21 °C (sauf avec l'option
  `ENHANCED_RESOLUTION` du micrologiciel, voir sa documentation).
- **Micrologiciel réglé avec `POWERON_WHEN_CHANGING_MODE`** : choisir un mode
  **allume** le climatiseur. Gladys l'allume alors avec le dernier mode vu ; si
  elle n'en a vu aucun depuis son démarrage, elle vous demande de choisir un
  mode. Sans cette option, changer de mode n'allume pas.
- **« Tout éteindre »** : selon ce qui l'expose (assistant vocal, HomeKit…), un
  « éteins tout » peut atteindre le climatiseur, même sans l'option.

## Valeurs actuelles ou anciennes ?

La carte ne publie une valeur que lorsqu'elle change, et le broker garde la
dernière sans dire de quand elle date. Gladys attend donc une preuve : une
nouvelle valeur du climatiseur reçue en direct (en pratique, la température de
la pièce ou une donnée de fonctionnement). Jusque-là, après un démarrage, le
statut dit « En attente de la prochaine valeur » et rien d'ancien n'est
affiché comme actuel. Cela peut durer si la température ne bouge pas.

Ensuite, les dernières valeurs du broker sont reprises **sans déclencher de
scène**, puisque leur changement a eu lieu avant. Les valeurs facultatives
(volets gauche/droite, température extérieure, sonde) attendent leur prochain
changement.

Quand la carte se déconnecte, le climatiseur est marqué injoignable ; ses
dernières valeurs restent visibles, avec leur date.

## Limites connues

- Après un ordre de la **télécommande infrarouge**, la carte ne connaît plus la
  position des volets haut/bas : Gladys garde l'ancienne.
- Le projet signale que la minuterie de la télécommande ne marche plus quand une
  carte est raccordée, et que les fonctions ECO, silence et nuit ne sont pas
  visibles.
- Si la carte reste connectée mais ne lit plus le climatiseur (câble), rien ne
  le dit : les valeurs cessent simplement de changer.
- Un pont entre deux brokers peut faire passer d'anciennes valeurs pour
  nouvelles : connectez Gladys au broker où publie la carte.
- Avec un broker qui ne parle que MQTT 3.1.1, Gladys ne peut pas savoir qu'une
  carte n'écoute pas : la commande est alors « envoyée, sans confirmation ».
- Pas de 3D auto, de mode passif, d'envoi de la température de la pièce, de
  données de fonctionnement ni d'énergie dans cette version. L'énergie publiée
  par la carte repart de zéro à chaque allumage.

## En cas de problème

- **« Rien reçu de… »** : vérifiez le préfixe, majuscules comprises. Un outil
  comme MQTT Explorer montre les sujets de la carte.
- **« Le broker a refusé la connexion »** : Gladys n'essaie plus. Corrigez
  l'utilisateur et le mot de passe, ou appuyez sur **Tester la connexion**.
- **« Le broker a refusé le message »** : l'utilisateur MQTT doit pouvoir écrire
  sur `<préfixe>/set/Power`, `set/Mode`, `set/Tsetpoint`, `set/Fan`,
  `set/Vanes` et `set/VanesLR`. Gladys n'écrit sur aucun autre sujet.
- Le bouton **Tester la connexion** écoute quelques secondes et dit ce que
  chaque carte envoie. Il ne publie rien.

## Sécurité

Le micrologiciel MHI-AC-Ctrl ne sait pas faire de TLS : entre la carte et le
broker, tout passe en clair. Quiconque peut écrire sur votre broker peut
commander le climatiseur : protégez-le par un mot de passe et gardez-le sur un
réseau de confiance.

## Crédits et marques

Les sujets et leurs valeurs viennent du projet
[MHI-AC-Ctrl](https://github.com/absalom-muc/MHI-AC-Ctrl) d'absalom-muc
(licence MIT). Voir `THIRD_PARTY_NOTICES.md`.

Mitsubishi Heavy Industries et les noms de ses produits sont des marques de
Mitsubishi Heavy Industries, Ltd. Intégration non officielle, non affiliée ni
approuvée par cette société ni par le projet MHI-AC-Ctrl.
