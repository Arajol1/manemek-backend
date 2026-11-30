const { Op } = require("sequelize");
const { calculerDistance } = require("../utils/geoUtils");
const { MouvementPresence, QRCode, User } = require("../models");
const {
  getLocalDateKey,
  parseTimeMinutes,
  getOrCreateConfig,
  syncPointageToJournal,
  ensureDailyClosure,
  buildJournalRange,
} = require("../services/presenceDayService");

exports.enregistrerPointage = async (req, res) => {
  console.info(`[presenceController.js] - enregistrerPointage : en cours...`);
  try {
    const { qrValue, latitude, longitude, wifiSsid, justification } = req.body;
    const idUtilisateur = req.user.idUtilisateur;

    const config = await ensureDailyClosure();

    // 1. Vérifier les données reçues
    if (!qrValue) {
      return res.status(400).json({
        message: "QR Code obligatoire.",
      });
    }

    if (config.exigerLocalisation && (latitude === undefined || longitude === undefined)) {
      return res.status(400).json({
        message: "QR Code et position GPS obligatoires.",
      });
    }

    // 2. Vérifier le QR Code de présence
    const qrRecord = await QRCode.findOne({
      where: {
        valeur: qrValue,
        type: "PRESENCE",
        actif: true,
      },
    });

    if (!qrRecord) {
      return res.status(404).json({
        message: "QR Code de présence invalide ou inactif.",
      });
    }

    // 3. Vérifier l'expiration du QR
    if (
      qrRecord.dateExpiration &&
      new Date(qrRecord.dateExpiration) < new Date()
    ) {
      return res.status(400).json({
        message: "Le QR Code de présence a expiré.",
      });
    }

    // 4. Vérifier la position GPS si activée
    if (config.exigerLocalisation && latitude !== undefined && longitude !== undefined) {
      const latitudeEntreprise = 3.848;
      const longitudeEntreprise = 11.5021;

      const distance = calculerDistance(
        latitude,
        longitude,
        latitudeEntreprise,
        longitudeEntreprise
      );

      const rayonAutorise = 100; // 100 mètres

      if (distance > rayonAutorise) {
        return res.status(403).json({
          message: "Vous êtes hors de la zone autorisée.",
        });
      }
    }

    // 5. Vérifier le Wi-Fi si activé
    if (config.autoriserWifi) {
      const wifiAutorise = "THEPUG_WIFI";
      if (wifiSsid !== wifiAutorise) {
        return res.status(403).json({
          message: "Vous n'êtes pas connecté au réseau Wi-Fi autorisé.",
        });
      }
    }

    // 6. Récupérer le dernier pointage DU JOUR uniquement
    const startOfDay = new Date();
    startOfDay.setHours(0, 0, 0, 0);

    const dernierPointage = await MouvementPresence.findOne({
      where: {
        idUtilisateur,
        dateHeure: { [Op.gte]: startOfDay },
      },
      order: [["dateHeure", "DESC"]],
    });

    // 7. Déterminer automatiquement ENTREE / SORTIE
    let type;
    if (!dernierPointage || dernierPointage.type === "SORTIE") {
      type = "ENTREE";
    } else {
      type = "SORTIE";
    }

    // Bloquer une nouvelle entrée QR si la fin de journée configurée est dépassée
    const now = new Date();
    const nowMinutes = now.getHours() * 60 + now.getMinutes();
    const endMinutes = parseTimeMinutes(config.heureFin, 17 * 60);
    if (type === "ENTREE" && nowMinutes > endMinutes) {
      return res.status(400).json({
        message: `La journée est clôturée depuis ${config.heureFin}. Impossible d'enregistrer une nouvelle entrée.`,
      });
    }

    // 8. Enregistrer le mouvement
    const pointage = await MouvementPresence.create({
      idUtilisateur,
      idQRCode: qrRecord.idQRCode,
      type,
      justification: justification || null,
      dateHeure: now,
    });

    // 9. Synchroniser le journal quotidien
    await syncPointageToJournal(pointage, config);

    return res.status(201).json({
      message: `Pointage ${type} enregistré avec succès.`,
      pointage,
    });
  } catch (error) {
    console.error(error);

    return res.status(500).json({
      message: "Erreur serveur.",
      error: error.message,
    });
  }
};

exports.getMonHistorique = async (req, res) => {
  console.info(`[presenceController.js] - getMonHistorique : en cours...`);
  try {
    const idUtilisateur = req.user.idUtilisateur;
    const historique = await MouvementPresence.findAll({
      where: { idUtilisateur },
      order: [["dateHeure", "DESC"]],
    });
    res.json(historique);
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: "Erreur serveur", error: error.message });
  }
};

exports.getHistoriqueParUtilisateur = async (req, res) => {
  console.info(`[presenceController.js] - getHistoriqueParUtilisateur : en cours...`);
  try {
    const { idUtilisateur } = req.params;
    const historique = await MouvementPresence.findAll({
      where: { idUtilisateur },
      order: [["dateHeure", "DESC"]],
    });
    res.json(historique);
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: "Erreur serveur", error: error.message });
  }
};

exports.getAllHistorique = async (req, res) => {
  console.info(`[presenceController.js] - getAllHistorique : en cours...`);
  try {
    await ensureDailyClosure();
    const historique = await MouvementPresence.findAll({
      include: [
        {
          model: User,
          as: "utilisateur",
          attributes: ["idUtilisateur", "nom", "prenom", "email", "avatarUri", "role", "poste"],
        },
      ],
      order: [["dateHeure", "DESC"]],
    });
    res.json(historique);
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: "Erreur serveur", error: error.message });
  }
};

// Enregistrer manuellement une présence ou absence pour un collaborateur
exports.enregistrerPointageManuel = async (req, res) => {
  console.info(`[presenceController.js] - enregistrerPointageManuel : en cours...`);
  try {
    const { idUtilisateur, type, justification } = req.body;

    if (!idUtilisateur) {
      return res.status(400).json({ message: "L'identifiant du collaborateur est requis." });
    }

    const targetUser = await User.findByPk(idUtilisateur);
    if (!targetUser) {
      return res.status(404).json({ message: "Collaborateur introuvable." });
    }

    const config = await getOrCreateConfig();
    const pointageType = type === "SORTIE" ? "SORTIE" : "ENTREE";
    const justif = justification || (pointageType === "ENTREE"
      ? `Présence signalée par ${req.user.prenom || ""} ${req.user.nom || ""}`.trim()
      : `Absence signalée par ${req.user.prenom || ""} ${req.user.nom || ""}`.trim());

    const pointage = await MouvementPresence.create({
      idUtilisateur,
      idQRCode: "MANUEL",
      type: pointageType,
      justification: justif,
      dateHeure: new Date(),
    });

    await syncPointageToJournal(pointage, config);

    const { enregistrerActivite } = require("../services/auditService");
    await enregistrerActivite({
      idUtilisateur,
      action: pointageType === "ENTREE" ? "PRESENCE_MANUELLE" : "ABSENCE_MANUELLE",
      description: pointageType === "ENTREE"
        ? `Présence validée par ${req.user.prenom || ""} ${req.user.nom || ""}`.trim()
        : `Absence signalée par ${req.user.prenom || ""} ${req.user.nom || ""}`.trim(),
      typeEntite: "PRESENCE",
      idEntite: pointage.idMouvement,
    });

    res.status(201).json({
      message: `Pointage ${pointageType === "ENTREE" ? "de présence" : "d'absence"} enregistré avec succès.`,
      pointage,
    });
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: "Erreur serveur", error: error.message });
  }
};

// Récupérer le statut de présence du jour pour chaque collaborateur
exports.getCollaborateursStatus = async (req, res) => {
  try {
    await ensureDailyClosure();

    const users = await User.findAll({
      where: { actif: true },
      attributes: ["idUtilisateur", "nom", "prenom", "email", "avatarUri", "poste", "role", "actif"],
      order: [["nom", "ASC"]],
    });

    const startOfDay = new Date();
    startOfDay.setHours(0, 0, 0, 0);

    const result = await Promise.all(
      users.map(async (u) => {
        const lastToday = await MouvementPresence.findOne({
          where: {
            idUtilisateur: u.idUtilisateur,
            dateHeure: {
              [Op.gte]: startOfDay,
            },
          },
          order: [["dateHeure", "DESC"]],
        });

        const isPresentToday = lastToday ? lastToday.type === "ENTREE" : false;

        return {
          ...u.toJSON(),
          isPresentToday,
          lastPointageToday: lastToday,
        };
      })
    );

    res.json(result);
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: "Erreur serveur", error: error.message });
  }
};

// Récupérer la configuration horaire et des règles de présence
exports.getConfig = async (req, res) => {
  try {
    const config = await getOrCreateConfig();
    res.json(config);
  } catch (error) {
    console.error("Erreur getConfig presence:", error);
    res.status(500).json({ message: "Erreur serveur", error: error.message });
  }
};

// Mettre à jour la configuration horaire (ADMIN uniquement)
exports.updateConfig = async (req, res) => {
  try {
    const {
      heureDebut,
      heureFin,
      toleranceRetardMinutes,
      rappelsPointage,
      exigerLocalisation,
      autoriserWifi,
      validiteQR,
    } = req.body;

    const config = await getOrCreateConfig();
    const nextDebut = heureDebut !== undefined ? String(heureDebut) : config.heureDebut;
    const nextFin = heureFin !== undefined ? String(heureFin) : config.heureFin;

    const timeRegex = /^([01]\d|2[0-3]):([0-5]\d)$/;
    if (!timeRegex.test(nextDebut) || !timeRegex.test(nextFin)) {
      return res.status(400).json({ message: "Format d'heure invalide (HH:mm attendu)." });
    }

    if (parseTimeMinutes(nextFin, 0) <= parseTimeMinutes(nextDebut, 0)) {
      return res.status(400).json({
        message: "L'heure de fin de journée doit être postérieure à l'heure de début.",
      });
    }

    const now = new Date();
    const todayKey = getLocalDateKey(now);
    const nowMinutes = now.getHours() * 60 + now.getMinutes();
    const newEndMinutes = parseTimeMinutes(nextFin, 17 * 60);

    let derniereClotureDate = config.derniereClotureDate;
    if (derniereClotureDate === todayKey && nowMinutes < newEndMinutes) {
      // L'admin a repoussé la fin de journée au-delà de l'heure actuelle : on rouvre la journée en cours
      const dt = new Date(now);
      dt.setDate(dt.getDate() - 1);
      derniereClotureDate = getLocalDateKey(dt);
    }

    await config.update({
      heureDebut: nextDebut,
      heureFin: nextFin,
      toleranceRetardMinutes:
        toleranceRetardMinutes !== undefined
          ? Math.max(0, parseInt(toleranceRetardMinutes, 10) || 0)
          : config.toleranceRetardMinutes,
      rappelsPointage:
        rappelsPointage !== undefined ? Boolean(rappelsPointage) : config.rappelsPointage,
      exigerLocalisation:
        exigerLocalisation !== undefined ? Boolean(exigerLocalisation) : config.exigerLocalisation,
      autoriserWifi:
        autoriserWifi !== undefined ? Boolean(autoriserWifi) : config.autoriserWifi,
      validiteQR: validiteQR !== undefined ? String(validiteQR) : config.validiteQR,
      derniereClotureDate,
    });

    await ensureDailyClosure();
    const refreshed = await getOrCreateConfig();

    res.json({
      message: "Configuration de présence mise à jour avec succès.",
      config: refreshed,
    });
  } catch (error) {
    console.error("Erreur updateConfig presence:", error);
    res.status(500).json({ message: "Erreur serveur", error: error.message });
  }
};

// Journal consolidé (jour unique ou plage from..to pour semaine/mois)
exports.getJournal = async (req, res) => {
  try {
    const todayKey = getLocalDateKey();
    const dateParam = req.query.date ? String(req.query.date) : null;
    const fromKey = req.query.from ? String(req.query.from) : (dateParam || todayKey);
    const toKey = req.query.to ? String(req.query.to) : (dateParam || todayKey);

    const dateRegex = /^\d{4}-\d{2}-\d{2}$/;
    if (!dateRegex.test(fromKey) || !dateRegex.test(toKey)) {
      return res.status(400).json({ message: "Format de date invalide (YYYY-MM-DD attendu)." });
    }

    if (fromKey > toKey) {
      return res.status(400).json({ message: "La date de début doit être antérieure à la date de fin." });
    }

    const result = await buildJournalRange(fromKey, toKey);

    const stats = {
      total: result.records.length,
      presents: result.records.filter((r) => r.status === "present").length,
      retards: result.records.filter((r) => r.status === "late").length,
      absents: result.records.filter((r) => r.status === "absent").length,
    };

    res.json({
      from: fromKey,
      to: toKey,
      ...result,
      stats,
    });
  } catch (error) {
    console.error("Erreur getJournal presence:", error);
    res.status(500).json({ message: "Erreur serveur", error: error.message });
  }
};
