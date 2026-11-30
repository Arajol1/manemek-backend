const { Op } = require('sequelize');
const { MouvementPresence, PresenceJournaliere, PresenceConfig, User } = require('../models');

const getLocalDateKey = (date = new Date()) => {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
};

const formatHHmm = (date = new Date()) => {
  const h = String(date.getHours()).padStart(2, '0');
  const m = String(date.getMinutes()).padStart(2, '0');
  return `${h}:${m}`;
};

const parseTimeMinutes = (hhmm, fallbackMinutes) => {
  if (!hhmm || typeof hhmm !== 'string' || !hhmm.includes(':')) return fallbackMinutes;
  const [hStr, mStr] = hhmm.split(':');
  const h = parseInt(hStr, 10);
  const m = parseInt(mStr, 10);
  if (Number.isNaN(h) || Number.isNaN(m)) return fallbackMinutes;
  return h * 60 + m;
};

const addDays = (dateKey, delta) => {
  const [y, m, d] = dateKey.split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  dt.setDate(dt.getDate() + delta);
  return getLocalDateKey(dt);
};

const listDateKeysBetween = (fromKey, toKey) => {
  const keys = [];
  let cursor = fromKey;
  let guard = 0;
  while (cursor <= toKey && guard < 400) {
    keys.push(cursor);
    cursor = addDays(cursor, 1);
    guard++;
  }
  return keys;
};

const getOrCreateConfig = async () => {
  let config = await PresenceConfig.findOne({ order: [['idConfig', 'ASC']] });
  if (!config) {
    config = await PresenceConfig.create({
      heureDebut: '08:00',
      heureFin: '17:00',
      toleranceRetardMinutes: 15,
      rappelsPointage: true,
      exigerLocalisation: true,
      autoriserWifi: false,
      validiteQR: '24 heures (journée complète)',
    });
  }
  return config;
};

const isLateArrival = (dateObj, config) => {
  const startMins = parseTimeMinutes(config.heureDebut, 8 * 60);
  const tolerance = Number(config.toleranceRetardMinutes || 0);
  const arrivalMins = dateObj.getHours() * 60 + dateObj.getMinutes();
  return arrivalMins > startMins + tolerance;
};

/**
 * Synchronise la table PresenceJournaliere lors d'un mouvement ENTREE ou SORTIE.
 */
const syncPointageToJournal = async (pointage, configInput = null) => {
  const config = configInput || (await getOrCreateConfig());
  const dateObj = new Date(pointage.dateHeure);
  const dateKey = getLocalDateKey(dateObj);
  const timeStr = formatHHmm(dateObj);
  const source = pointage.idQRCode === 'MANUEL' ? 'MANUEL' : pointage.idQRCode === 'AUTO_CLOTURE' ? 'CLOTURE_AUTO' : 'QR';
  const isManualAbsence =
    pointage.type === 'SORTIE' &&
    String(pointage.justification || '').toLowerCase().includes('absence');

  const existing = await PresenceJournaliere.findOne({
    where: { idUtilisateur: pointage.idUtilisateur, date: dateKey },
  });

  if (!existing) {
    if (pointage.type === 'ENTREE') {
      return PresenceJournaliere.create({
        idUtilisateur: pointage.idUtilisateur,
        date: dateKey,
        heureArrivee: timeStr,
        heureDepart: null,
        statut: isLateArrival(dateObj, config) ? 'RETARD' : 'PRESENT',
        source,
        localisation: source === 'MANUEL' ? 'Pointage manuel' : 'Siège (QR)',
        justification: pointage.justification || null,
        cloturee: false,
      });
    }

    return PresenceJournaliere.create({
      idUtilisateur: pointage.idUtilisateur,
      date: dateKey,
      heureArrivee: null,
      heureDepart: timeStr,
      statut: 'ABSENT',
      source,
      localisation: isManualAbsence ? 'Absence signalée' : 'Non pointé',
      justification: pointage.justification || null,
      cloturee: source === 'CLOTURE_AUTO',
    });
  }

  if (pointage.type === 'ENTREE') {
    const arriveeToSave =
      !existing.heureArrivee || timeStr < existing.heureArrivee ? timeStr : existing.heureArrivee;
    const [ah, am] = arriveeToSave.split(':').map(Number);
    const arriveeDate = new Date(dateObj);
    arriveeDate.setHours(ah, am, 0, 0);

    await existing.update({
      heureArrivee: arriveeToSave,
      heureDepart: existing.statut === 'ABSENT' ? null : existing.heureDepart,
      statut: isLateArrival(arriveeDate, config) ? 'RETARD' : 'PRESENT',
      source,
      localisation: source === 'MANUEL' ? 'Pointage manuel' : 'Siège (QR)',
      justification: pointage.justification || existing.justification,
      cloturee: false,
    });
  } else if (pointage.type === 'SORTIE') {
    if (isManualAbsence) {
      await existing.update({
        heureDepart: timeStr,
        statut: 'ABSENT',
        source: 'MANUEL',
        localisation: 'Absence signalée',
        justification: pointage.justification || existing.justification,
      });
    } else {
      await existing.update({
        heureDepart: timeStr,
        cloturee: source === 'CLOTURE_AUTO' ? true : existing.cloturee,
      });
    }
  }

  return existing;
};

/**
 * Clôture une journée précise :
 * - Crée des sorties automatiques à heureFin pour ceux encore "en cours"
 * - Enregistre les employés actifs sans entrée comme ABSENT dans PresenceJournaliere
 */
const cloturerDate = async (dateKey, config) => {
  const activeUsers = await User.findAll({
    where: { actif: true },
    attributes: ['idUtilisateur', 'nom', 'prenom', 'createdAt'],
  });

  const [y, m, d] = dateKey.split('-').map(Number);
  const startOfDay = new Date(y, m - 1, d, 0, 0, 0, 0);
  const endOfDay = new Date(y, m - 1, d, 23, 59, 59, 999);
  const [fh, fm] = (config.heureFin || '17:00').split(':').map(Number);
  const closureTimeDate = new Date(y, m - 1, d, fh || 17, fm || 0, 0, 0);

  const dayMovements = await MouvementPresence.findAll({
    where: {
      dateHeure: { [Op.between]: [startOfDay, endOfDay] },
    },
    order: [['dateHeure', 'ASC']],
  });

  const byUserMovements = new Map();
  for (const mv of dayMovements) {
    if (!byUserMovements.has(mv.idUtilisateur)) {
      byUserMovements.set(mv.idUtilisateur, []);
    }
    byUserMovements.get(mv.idUtilisateur).push(mv);
  }

  for (const user of activeUsers) {
    if (user.createdAt && getLocalDateKey(new Date(user.createdAt)) > dateKey) {
      continue;
    }

    const userMvs = byUserMovements.get(user.idUtilisateur) || [];
    const lastMv = userMvs[userMvs.length - 1];
    const hasEntree = userMvs.some((mv) => mv.type === 'ENTREE');
    const isManualAbsence =
      lastMv &&
      lastMv.type === 'SORTIE' &&
      String(lastMv.justification || '').toLowerCase().includes('absence');

    // Si l'employé est toujours en statut ENTREE en fin de journée, on clôture sa sortie à heureFin
    if (lastMv && lastMv.type === 'ENTREE') {
      const sortieAuto = await MouvementPresence.create({
        idUtilisateur: user.idUtilisateur,
        idQRCode: 'AUTO_CLOTURE',
        type: 'SORTIE',
        dateHeure: closureTimeDate,
        justification: `Clôture automatique de fin de journée (${config.heureFin})`,
      });
      await syncPointageToJournal(sortieAuto, config);
    }

    const existingJournal = await PresenceJournaliere.findOne({
      where: { idUtilisateur: user.idUtilisateur, date: dateKey },
    });

    if (!existingJournal) {
      if (hasEntree && !isManualAbsence) {
        const firstEntree = userMvs.find((mv) => mv.type === 'ENTREE');
        const arriveeDate = new Date(firstEntree.dateHeure);
        await PresenceJournaliere.create({
          idUtilisateur: user.idUtilisateur,
          date: dateKey,
          heureArrivee: formatHHmm(arriveeDate),
          heureDepart: lastMv && lastMv.type === 'SORTIE' ? formatHHmm(new Date(lastMv.dateHeure)) : config.heureFin,
          statut: isLateArrival(arriveeDate, config) ? 'RETARD' : 'PRESENT',
          source: firstEntree.idQRCode === 'MANUEL' ? 'MANUEL' : 'QR',
          localisation: firstEntree.idQRCode === 'MANUEL' ? 'Pointage manuel' : 'Siège (QR)',
          cloturee: true,
        });
      } else {
        await PresenceJournaliere.create({
          idUtilisateur: user.idUtilisateur,
          date: dateKey,
          heureArrivee: null,
          heureDepart: null,
          statut: 'ABSENT',
          source: 'CLOTURE_AUTO',
          localisation: 'Non pointé',
          justification: `Absence constatée à la fin de journée (${config.heureFin})`,
          cloturee: true,
        });
      }
    } else if (!existingJournal.cloturee) {
      await existingJournal.update({
        cloturee: true,
        heureDepart:
          existingJournal.statut !== 'ABSENT' && !existingJournal.heureDepart
            ? config.heureFin
            : existingJournal.heureDepart,
      });
    }
  }
};

/**
 * Vérifie si la journée précédente ou la journée courante (après heureFin) doit être clôturée.
 */
const ensureDailyClosure = async () => {
  const config = await getOrCreateConfig();
  const now = new Date();
  const todayKey = getLocalDateKey(now);
  const yesterdayKey = addDays(todayKey, -1);

  // 1. Clôturer hier (et rattraper jusqu'à 7 jours si le serveur était éteint)
  if (!config.derniereClotureDate || config.derniereClotureDate < yesterdayKey) {
    const startBackfill = config.derniereClotureDate
      ? addDays(config.derniereClotureDate, 1)
      : yesterdayKey;
    const minBackfill = addDays(todayKey, -7);
    const effectiveStart = startBackfill < minBackfill ? minBackfill : startBackfill;
    const datesToClose = listDateKeysBetween(effectiveStart, yesterdayKey);

    for (const dKey of datesToClose) {
      await cloturerDate(dKey, config);
    }
    await config.update({ derniereClotureDate: yesterdayKey });
  }

  // 2. Si l'heure actuelle >= heureFin, clôturer aujourd'hui
  const nowMinutes = now.getHours() * 60 + now.getMinutes();
  const endMinutes = parseTimeMinutes(config.heureFin, 17 * 60);

  if (nowMinutes >= endMinutes && config.derniereClotureDate !== todayKey) {
    await cloturerDate(todayKey, config);
    await config.update({ derniereClotureDate: todayKey });
  }

  return config;
};

/**
 * Construit les enregistrements journaliers consolidés pour une plage [fromKey, toKey]
 * (fusionne PresenceJournaliere, MouvementPresence et employés actifs pour aujourd'hui).
 */
const buildJournalRange = async (fromKey, toKey) => {
  const config = await ensureDailyClosure();
  const now = new Date();
  const todayKey = getLocalDateKey(now);
  const nowMinutes = now.getHours() * 60 + now.getMinutes();
  const endMinutes = parseTimeMinutes(config.heureFin, 17 * 60);
  const isClosedToday = nowMinutes >= endMinutes || config.derniereClotureDate === todayKey;

  const [journalRows, users, mouvementsRange] = await Promise.all([
    PresenceJournaliere.findAll({
      where: { date: { [Op.between]: [fromKey, toKey] } },
      include: [
        {
          model: User,
          as: 'utilisateur',
          attributes: ['idUtilisateur', 'nom', 'prenom', 'email', 'avatarUri', 'role', 'poste', 'actif'],
        },
      ],
    }),
    User.findAll({
      attributes: ['idUtilisateur', 'nom', 'prenom', 'email', 'avatarUri', 'role', 'poste', 'actif', 'createdAt'],
      order: [['nom', 'ASC']],
    }),
    MouvementPresence.findAll({
      where: {
        dateHeure: {
          [Op.between]: [
            new Date(`${fromKey}T00:00:00`),
            new Date(`${toKey}T23:59:59.999`),
          ],
        },
      },
      order: [['dateHeure', 'ASC']],
    }),
  ]);

  const userMap = new Map(users.map((u) => [u.idUtilisateur, u]));
  const journalMap = new Map();
  for (const row of journalRows) {
    journalMap.set(`${row.idUtilisateur}_${row.date}`, row);
  }

  // Indexer les mouvements bruts par (user, date) pour connaître le dernier état en direct
  const mvmtMap = new Map();
  for (const mv of mouvementsRange) {
    const dKey = getLocalDateKey(new Date(mv.dateHeure));
    const key = `${mv.idUtilisateur}_${dKey}`;
    if (!mvmtMap.has(key)) mvmtMap.set(key, []);
    mvmtMap.get(key).push(mv);
  }

  const dates = listDateKeysBetween(fromKey, toKey);
  const records = [];

  for (const dKey of dates) {
    if (dKey > todayKey) continue;

    // Utilisateurs ayant déjà une entrée journal ou un mouvement à cette date, + tous les actifs
    const handledUsers = new Set();

    for (const u of users) {
      const key = `${u.idUtilisateur}_${dKey}`;
      const jRow = journalMap.get(key);
      const uMvs = mvmtMap.get(key) || [];
      const createdDay = u.createdAt ? getLocalDateKey(new Date(u.createdAt)) : '1970-01-01';

      if (!jRow && uMvs.length === 0) {
        if (!u.actif || createdDay > dKey) continue;
      }

      handledUsers.add(u.idUtilisateur);

      const lastMv = uMvs[uMvs.length - 1];
      const firstEntree = uMvs.find((mv) => mv.type === 'ENTREE');
      const lastSortie = [...uMvs].reverse().find((mv) => mv.type === 'SORTIE');

      let heureArrivee = jRow?.heureArrivee || (firstEntree ? formatHHmm(new Date(firstEntree.dateHeure)) : null);
      let heureDepart = jRow?.heureDepart || (lastSortie ? formatHHmm(new Date(lastSortie.dateHeure)) : null);
      let statut = jRow?.statut || 'ABSENT';
      let localisation = jRow?.localisation || 'Non pointé';
      let justification = jRow?.justification || lastMv?.justification || null;
      let source = jRow?.source || (firstEntree?.idQRCode === 'MANUEL' ? 'MANUEL' : 'QR');

      if (!jRow && firstEntree) {
        const isManualAbsence =
          lastMv &&
          lastMv.type === 'SORTIE' &&
          String(lastMv.justification || '').toLowerCase().includes('absence');
        if (isManualAbsence) {
          statut = 'ABSENT';
          localisation = 'Absence signalée';
          source = 'MANUEL';
        } else {
          statut = isLateArrival(new Date(firstEntree.dateHeure), config) ? 'RETARD' : 'PRESENT';
          localisation = firstEntree.idQRCode === 'MANUEL' ? 'Pointage manuel' : 'Siège (QR)';
        }
      }

      const isPresentCurrently =
        dKey === todayKey &&
        !isClosedToday &&
        Boolean(lastMv && lastMv.type === 'ENTREE');

      records.push({
        id: key,
        date: dKey,
        idUtilisateur: u.idUtilisateur,
        nom: u.nom || '',
        prenom: u.prenom || '',
        email: u.email || '',
        avatarUri: u.avatarUri || null,
        role: u.poste || u.role || 'Collaborateur',
        checkIn: heureArrivee || '--:--',
        checkOut: heureDepart || (statut !== 'ABSENT' && !isClosedToday && dKey === todayKey ? 'En cours' : '--:--'),
        status: statut === 'PRESENT' ? 'present' : statut === 'RETARD' ? 'late' : 'absent',
        statutRaw: statut,
        source,
        location: localisation,
        justification,
        cloturee: Boolean(jRow?.cloturee || (dKey === todayKey && isClosedToday) || dKey < todayKey),
        isPresentCurrently,
      });
    }

    // Sécurité si un mouvement existe pour un ID absent de users
    for (const [key, jRow] of journalMap.entries()) {
      if (!key.endsWith(`_${dKey}`)) continue;
      if (handledUsers.has(jRow.idUtilisateur)) continue;
      const u = jRow.utilisateur || userMap.get(jRow.idUtilisateur);
      if (!u) continue;
      records.push({
        id: key,
        date: dKey,
        idUtilisateur: u.idUtilisateur,
        nom: u.nom || '',
        prenom: u.prenom || '',
        email: u.email || '',
        avatarUri: u.avatarUri || null,
        role: u.poste || u.role || 'Collaborateur',
        checkIn: jRow.heureArrivee || '--:--',
        checkOut: jRow.heureDepart || '--:--',
        status: jRow.statut === 'PRESENT' ? 'present' : jRow.statut === 'RETARD' ? 'late' : 'absent',
        statutRaw: jRow.statut,
        source: jRow.source,
        location: jRow.localisation || 'Non pointé',
        justification: jRow.justification || null,
        cloturee: Boolean(jRow.cloturee),
        isPresentCurrently: false,
      });
    }
  }

  return {
    config: {
      heureDebut: config.heureDebut,
      heureFin: config.heureFin,
      toleranceRetardMinutes: config.toleranceRetardMinutes,
      rappelsPointage: config.rappelsPointage,
      exigerLocalisation: config.exigerLocalisation,
      autoriserWifi: config.autoriserWifi,
      validiteQR: config.validiteQR,
      derniereClotureDate: config.derniereClotureDate,
    },
    todayKey,
    isClosedToday,
    records,
  };
};

module.exports = {
  getLocalDateKey,
  formatHHmm,
  parseTimeMinutes,
  getOrCreateConfig,
  syncPointageToJournal,
  cloturerDate,
  ensureDailyClosure,
  buildJournalRange,
};
