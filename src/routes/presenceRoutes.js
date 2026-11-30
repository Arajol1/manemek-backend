const express = require('express');
const router = express.Router();
const presenceController = require('../controllers/presenceController');
const qrController = require('../controllers/qrController');
const { authorizeRole, authenticateToken } = require('../middlewares/auth');

router.use(authenticateToken);

// Configuration horaire et règles de présence (Lecture tous authentifiés, modification ADMIN uniquement)
router.get('/config', presenceController.getConfig);
router.put('/config', authorizeRole('ADMIN'), presenceController.updateConfig);

// Journal journalier / plage de dates (jour, semaine, mois) avec présence, retards et absents
router.get('/journal', authorizeRole('ADMIN', 'RESPONSABLE'), presenceController.getJournal);

// Enregistrement manuel d'une présence ou absence (Admin/Responsable)
router.post('/manual', authorizeRole('ADMIN', 'RESPONSABLE'), presenceController.enregistrerPointageManuel);
// Statut de présence du jour pour chaque collaborateur
router.get('/status-collaborateurs', authorizeRole('ADMIN', 'RESPONSABLE'), presenceController.getCollaborateursStatus);

// Enregistrement du pointage (Accessible à tous les utilisateurs connectés)
router.post('/scan', presenceController.enregistrerPointage);
// Consultation de l'historique de présence (Accessible à tous les utilisateurs connectés)
router.get('/history', authorizeRole('COLLABORATEUR'), presenceController.getMonHistorique);
// Consultation de l'historique de présence de toute l'entreprise (Admin/Responsable)
router.get('/all', authorizeRole('ADMIN', 'RESPONSABLE'), presenceController.getAllHistorique);

// Consultation de l'historique de présence par utilisateur (Accessible uniquement aux administrateurs et responsables)
router.get('/history/:idUtilisateur', authorizeRole('ADMIN','RESPONSABLE'), presenceController.getHistoriqueParUtilisateur);
// creation d'un QR code de présence (Accessible uniquement aux administrateurs et  responsables)
router.get('/today', authorizeRole("ADMIN", "RESPONSABLE"), qrController.getQRPresenceToday );
module.exports = router;