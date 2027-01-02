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
   être ceux d'origine (`MHI-AC-Ctrl.h` non modifié, et les préfixes
   `set/` et `OpData/` de `support.h`). Le portage ESPHome utilise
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
alors de lui-même, sauf si le micrologiciel a l'option `CONTINUE_WITHOUT_MQTT`. Pour les autres numéros, voyez la notice de votre appareil.

## Commandes

Sans l'option **Autoriser les commandes**, Gladys n'envoie rien, **sauf
l'arrêt**.

- Une commande est réussie quand la carte publie le nouvel état. Si le
  climatiseur était déjà dans cet état, la carte ne publie rien : sa réponse
  « o.k. » vaut alors réussite. Que le broker ait pris le message ne suffit pas :
  sans nouvelle de la carte après 3,5 secondes, la commande est « envoyée, pas
  encore confirmée ». La consigne n'a pas de réponse : renvoyer celle qui est
  déjà réglée n'est jamais confirmé.
- L'état affiché vient toujours de la carte, pas de la commande.
- Une commande autre que l'arrêt part **une seule fois**, et seulement si le
  broker répond à ce moment-là. Elle n'est jamais renvoyée toute seule. Si le
  broker n'en accuse pas réception, l'intégration coupe la connexion pour qu'elle
  ne parte pas plus tard.
- **Broker lent** (distant, par exemple) : au-delà d'environ 1,1 seconde pour
  répondre, un arrêt marche mais fait refaire la connexion, et peut être dit « non
  confirmé » ; au-delà de 1,5 seconde, tout sauf l'arrêt est refusé.
- Une consigne hors de 18 à 30 °C est refusée. Le climatiseur ne connaît que
  les degrés entiers : 20,5 °C devient 21 °C (sauf avec l'option
  `ENHANCED_RESOLUTION` du micrologiciel, voir sa documentation).
- **Micrologiciel réglé avec `POWERON_WHEN_CHANGING_MODE`** : choisir un mode
  **allume** le climatiseur. Gladys l'allume alors avec le dernier mode vu ; si
  elle n'en a vu aucun depuis le retour de la connexion au broker ou de la
  carte, elle vous demande de choisir un mode. Sans cette option, changer de mode
  n'allume pas.
- **« Tout éteindre »** : selon ce qui l'expose (assistant vocal, HomeKit…), un
  « éteins tout » peut atteindre le climatiseur, même sans l'option.

### L'arrêt

L'arrêt part même si la carte est annoncée hors ligne. Si la connexion au broker
est coupée ou morte, l'intégration se reconnecte et le renvoie.

L'arrêt est réussi quand le climatiseur est vu éteint. Sinon, il reste en mémoire
**2 minutes au plus** après votre demande, et il est renvoyé à chaque retour de la
connexion de Gladys ou de la carte, jusqu'à ce que la carte réponde qu'elle l'a
reçu (tous les quarts de seconde pendant 5 secondes, 120 fois au plus en tout). Un
arrêt reçu deux fois ne change rien.

Pendant ces 2 minutes, il est abandonné seulement si :

- vous allumez le climatiseur ou choisissez un mode depuis Gladys, et que cette
  commande est partie. La consigne, la ventilation, les volets, ou une commande non
  envoyée, ne l'annulent pas ;
- Gladys voit qu'il a été rallumé à la télécommande : éteint, puis allumé, sans que
  la carte ni Gladys aient perdu la connexion entre les deux. Si la carte était
  déconnectée, Gladys ne peut pas le voir, et peut éteindre le climatiseur ;
- l'intégration redémarre.

Ensuite, à vous de recommencer.

L'arrêt ne part pas si le broker reste injoignable, s'il a refusé vos
identifiants ou le message, s'il a fermé deux fois la connexion sans répondre
(nouvel essai plus tard), si la configuration n'est pas encore lue ou pas
valide, ou si le préfixe n'est plus configuré.

### Ce que Gladys montre quand une commande échoue

Gladys n'affiche pas la raison donnée par l'intégration : elle est seulement
dans les journaux de l'intégration.

- **Tableau de bord, Gladys 5.3.4 ou plus** : « La commande envoyée à « … » a
  échoué. L'appareil est peut-être injoignable », le même texte que la commande
  soit non envoyée, non appliquée, ou envoyée et pas encore confirmée. Le bouton
  revient au dernier état connu.
- **Tableau de bord, Gladys 5.1.0 à 5.3.3** : aucun message, et le bouton reste
  sur ce que vous avez demandé, même si rien ne s'est passé.
- **Scène, assistant vocal, HomeKit** : rien.

Un arrêt qui n'a pas abouti est donc aussi écrit au début du **statut de
l'intégration** (sa page dans Gladys) : « ARRÊT NON ENVOYÉ à… » ou « ARRÊT NON
CONFIRMÉ… », jusqu'à ce que le climatiseur soit vu éteint, ou obéisse à une marche ou
à un mode envoyés depuis Gladys.

## Valeurs actuelles ou anciennes ?

La carte ne publie une valeur que lorsqu'elle change, et le broker garde la
dernière sans dire de quand elle date. Gladys attend donc une preuve : une
nouvelle valeur du climatiseur reçue en direct (en pratique, la température de
la pièce ou une donnée de fonctionnement). Jusque-là, après un démarrage, le
statut dit « En attente de la prochaine valeur » et rien d'ancien n'est
affiché comme actuel. Cela peut durer si la température ne bouge pas.

Ensuite, les dernières valeurs du broker sont reprises **sans déclencher de
scène**, puisque leur changement a eu lieu avant (sauf le code d'erreur : un
texte n'a pas de date dans Gladys, une scène peut donc démarrer). Les valeurs facultatives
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
  le dit : les valeurs cessent simplement de changer, et la carte répond encore
  « o.k. ». Un arrêt peut alors être dit réussi sur un climatiseur allumé.
- **Mode passif** des micrologiciels récents : la carte répond « o.k. » mais
  n'applique aucune commande, arrêt compris.
- **Une commande dite non confirmée peut encore s'appliquer plus tard.** Couper
  la connexion reprend ce qui n'a pas atteint le broker. Ce que le broker, ou la
  machine où il tourne, a déjà reçu ne peut pas être repris : un broker qui se
  fige à cet instant précis, ou une carte dont le Wi-Fi revient, peut le
  transmettre ensuite. Regardez le climatiseur avant de le laisser.
- Sans broker pendant 2 minutes, la carte laisse le climatiseur s'arrêter de
  lui-même, sauf avec l'option `CONTINUE_WITHOUT_MQTT` du micrologiciel : il
  continue alors.
- Un pont entre deux brokers peut faire passer d'anciennes valeurs pour
  nouvelles : connectez Gladys au broker où publie la carte.
- Avec un broker qui ne parle que MQTT 3.1.1, Gladys ne peut pas savoir qu'une
  carte n'écoute pas : la commande est alors « envoyée, pas encore confirmée ».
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
