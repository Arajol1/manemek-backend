// src/controllers/userController.js
const fs = require('fs');
const path = require('path');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { User } = require('../models');

const generateActivationCode = require('../utils/generateActivationCode');
const {
  envoyerCodeActivation
} = require('../services/emailService');

// connexion d'un utilisateur

exports.login = async (req, res) => {
  console.info(`[userController.js] - login : en cours...`);
  try {
    let { email, password } = req.body;
    if (email) email = email.trim().toLowerCase();

    const user = await User.findOne({
      where: { email }
    });

    if (!user) {
      return res.status(404).json({
        message: 'Utilisateur introuvable.'
      });
    }

    if (!user.actif || !user.password) {
      return res.status(403).json({
        message: 'Compte non activé. Veuillez utiliser le code reçu par email.'
      });
    }

    const isMatch = await bcrypt.compare(
      password,
      user.password
    );

    if (!isMatch) {
      return res.status(400).json({
        message: 'Mot de passe incorrect.'
      });
    }

    // Bloquer les collaborateurs sur la plateforme web
    if (req.body.platform === 'web' && user.role === 'COLLABORATEUR') {
      return res.status(403).json({
        message: "Accès refusé ! \n Veuillez utiliser l'application mobile."
      });
    }

    const token = jwt.sign(
      {
        idUtilisateur: user.idUtilisateur,
        nom: user.nom,
        prenom: user.prenom,
        email: user.email,
        role: user.role
      },
      process.env.JWT_SECRET,
      {
        expiresIn: '24h'
      }
    );

    res.json({
      message: 'Connexion réussie',

      token,

      user: {
        idUtilisateur: user.idUtilisateur,
        nom: user.nom,
        prenom: user.prenom,
        email: user.email,
        role: user.role,
        phone: user.phone,
        avatarUri: user.avatarUri
      }
    });

  } catch (error) {

    console.error(error);

    res.status(500).json({
      message: 'Erreur serveur',
      error: error.message
    });
  }
};



// profile de l'utilisateur connecté


exports.getMe = async (req, res) => {
  console.info(`[userController.js] - getMe : en cours...`);
  try {

    const user = await User.findByPk(
      req.user.idUtilisateur,
      {
        attributes: {
          exclude: [
            'password',
            'codeActivation',
            'expirationCodeActivation'
          ]
        }
      }
    );

    if (!user) {
      return res.status(404).json({
        message: 'Utilisateur introuvable.'
      });
    }

    res.json(user);

  } catch (error) {

    res.status(500).json({
      message: 'Erreur serveur',
      error: error.message
    });
  }
};

// cree un utilisateur(admin uniquement) et envoie le code d'activation par email

exports.createUser = async (req, res) => {
  console.info(`[userController.js] - createUser : en cours...`);
  try {

    let {
      nom,
      prenom,
      email,
      role,
      poste,
      telephone,
      departement,
      niveauAcces
    } = req.body;

    if (email) email = email.trim().toLowerCase();

    if (role === 'RESPONSABLE' && !departement) {
      return res.status(400).json({
        message: 'Le département est obligatoire pour un responsable.'
      });
    }

    const existingUser = await User.findOne({
      where: { email }
    });

    if (existingUser) {
      return res.status(400).json({
        message: 'Cet email est déjà utilisé.'
      });
    }

    const codeActivation = generateActivationCode();

    const expirationCodeActivation = new Date(
      Date.now() + 24 * 60 * 60 * 1000
    );

    const newUser = await User.create({

      nom,
      prenom,
      email,

      password: null,

      role,

      poste,
      telephone,
      departement,
      niveauAcces,

      actif: false,

      codeActivation,
      expirationCodeActivation
    });

    try {
      await envoyerCodeActivation(
        newUser,
        codeActivation
      );
    } catch (emailError) {
      await newUser.destroy();
      console.error(
        'Erreur envoi email :',
        emailError
      );
      return res.status(500).json({
        message: 'Utilisateur non créé : impossible d’envoyer l’email. Vérifiez vos identifiants EMAIL_USER et EMAIL_PASSWORD dans le fichier .env.'
      });
    }

    try {
      const { enregistrerActivite } = require('../services/auditService');
      const auteur = (req.user && (`${req.user.prenom || ''} ${req.user.nom || ''}`.trim() || req.user.email)) || 'Administrateur';
      await enregistrerActivite({
        idUtilisateur: newUser.idUtilisateur,
        action: 'CREATION_COMPTE',
        description: `Compte créé par ${auteur}`,
        typeEntite: 'USER',
        idEntite: newUser.idUtilisateur,
      });
    } catch (e) {
      console.warn('Erreur log audit creation user', e);
    }

    res.status(201).json({
      message: 'Utilisateur créé. Le code d’activation a été envoyé par email.',
      user: {
        idUtilisateur: newUser.idUtilisateur,
        nom: newUser.nom,
        prenom: newUser.prenom,
        email: newUser.email,
        telephone: newUser.telephone,
        role: newUser.role,
        actif: newUser.actif
      }
    });

  } catch (error) {

    console.error(error);

    res.status(500).json({
      message: 'Erreur serveur',
      error: error.message
    });
  }
};


// activation du compte utilisateur avec le code reçu par email et définition du mot de passe

exports.activateAccount = async (req, res) => {
  console.info(`[userController.js] - activateAccount : en cours...`);
  try {

    let {
      email,
      code,
      password
    } = req.body;

    if (email) email = email.trim().toLowerCase();

    if (!email || !code || !password) {
      return res.status(400).json({
        message:
          'Email, code et mot de passe sont obligatoires.'
      });
    }

    if (password.length < 8) {
      return res.status(400).json({
        message:
          'Le mot de passe doit contenir au moins 8 caractères.'
      });
    }

    const user = await User.findOne({
      where: { email }
    });

    if (!user) {
      return res.status(404).json({
        message: 'Utilisateur introuvable.'
      });
    }

    if (user.actif) {
      return res.status(400).json({
        message: 'Ce compte est déjà activé.'
      });
    }

    if (!user.codeActivation) {
      return res.status(400).json({
        message: 'Aucun code d’activation valide.'
      });
    }

    if (user.codeActivation !== code) {
      return res.status(400).json({
        message: 'Code d’activation incorrect.'
      });
    }

    if (
      !user.expirationCodeActivation ||
      new Date() >
        new Date(user.expirationCodeActivation)
    ) {
      return res.status(400).json({
        message: 'Le code d’activation a expiré.'
      });
    }

    const hashedPassword = await bcrypt.hash(
      password,
      10
    );

    await user.update({

      password: hashedPassword,

      actif: true,

      codeActivation: null,

      expirationCodeActivation: null
    });

    res.json({

      message:
        'Compte activé avec succès. Vous pouvez maintenant vous connecter.'
    });

  } catch (error) {

    console.error(error);

    res.status(500).json({
      message: 'Erreur serveur',
      error: error.message
    });
  }
};


// renvoyer un nouveau code d'activation si l'utilisateur ne l'a pas reçu ou s'il a expiré

exports.resendActivationCode = async (req, res) => {
  console.info(`[userController.js] - resendActivationCode : en cours...`);
  try {

    let { email } = req.body;
    if (email) email = email.trim().toLowerCase();

    const user = await User.findOne({
      where: { email }
    });

    if (!user) {
      return res.status(404).json({
        message: 'Utilisateur introuvable.'
      });
    }

    if (user.actif) {
      return res.status(400).json({
        message: 'Ce compte est déjà activé.'
      });
    }

    const codeActivation = generateActivationCode();

    const expirationCodeActivation = new Date(
      Date.now() + 24 * 60 * 60 * 1000
    );

    await user.update({
      codeActivation,
      expirationCodeActivation
    });

    try {

      await envoyerCodeActivation(
        user,
        codeActivation
      );

    } catch (emailError) {

      console.error(emailError);

      return res.status(500).json({
        message: 'Impossible d’envoyer le nouvel email.'
      });
    }

    res.json({
      message:
        'Un nouveau code d’activation a été envoyé.'
    });

  } catch (error) {

    console.error(error);

    res.status(500).json({
      message: 'Erreur serveur',
      error: error.message
    });
  }
};


// obtenir la liste de tous les utilisateurs (admin uniquement)

exports.getAllUsers = async (req, res) => {
  console.info(`[userController.js] - getAllUsers : en cours...`);
  try {

    const users = await User.findAll({

      attributes: {
        exclude: [
          'password',
          'codeActivation',
          'expirationCodeActivation'
        ]
      }

    });

    res.json(users);

  } catch (error) {

    res.status(500).json({
      message: 'Erreur serveur',
      error: error.message
    });
  }
};


//modifier les informations d'un utilisateur (admin uniquement)

exports.updateUser = async (req, res) => {
  console.info(`[userController.js] - updateUser : en cours...`);
  try {

    const { id } = req.params;

    let {
      nom,
      prenom,
      email,
      password,
      role,
      poste,
      telephone,
      departement,
      niveauAcces,
      competences,
      actif
    } = req.body;

    if (email) email = email.trim().toLowerCase();

    if (role === 'RESPONSABLE' && !departement) {
      return res.status(400).json({
        message: 'Le département est obligatoire pour un responsable.'
      });
    }

    const user = await User.findByPk(id);

    if (!user) {
      return res.status(404).json({
        message: 'Utilisateur introuvable.'
      });
    }

    if (user.role === 'ADMIN' && parseInt(id) !== req.user.idUtilisateur) {
      const requester = await User.findByPk(req.user.idUtilisateur);
      if (!requester || requester.niveauAcces !== 'SUPER_ADMIN') {
        return res.status(403).json({
          message: 'Vous n\'avez pas l\'autorisation de modifier un autre compte administrateur.'
        });
      }
    }

    if (email && email !== user.email) {

      const existingUser = await User.findOne({
        where: { email }
      });

      if (existingUser) {
        return res.status(400).json({
          message: 'Cet email est déjà utilisé.'
        });
      }
    }

    const updateData = {
      nom,
      prenom,
      email,
      role,
      poste,
      telephone,
      departement,
      niveauAcces
    };

    if (competences !== undefined) {
      updateData.competences = competences;
    }

    if (typeof actif === 'boolean') {
      updateData.actif = actif;
    }

    if (password) {

      updateData.password =
        await bcrypt.hash(password, 10);
    }

    await user.update(updateData);

    const { enregistrerActivite } = require('../services/auditService');
    const auteurModif = (req.user && (`${req.user.prenom || ''} ${req.user.nom || ''}`.trim() || req.user.email)) || 'Administrateur';
    await enregistrerActivite({
      idUtilisateur: user.idUtilisateur,
      action: 'MODIFICATION_PROFIL',
      description: `Profil et compétences mis à jour par ${auteurModif}`,
      typeEntite: 'USER',
      idEntite: user.idUtilisateur,
    });

    res.json({

      message:
        'Utilisateur mis à jour avec succès',

      user: {
        idUtilisateur: user.idUtilisateur,
        nom: user.nom,
        prenom: user.prenom,
        email: user.email,
        role: user.role,
        telephone: user.telephone,
        actif: user.actif
      }
    });

  } catch (error) {

    console.error(error);

    res.status(500).json({
      message: 'Erreur serveur',
      error: error.message
    });
  }
};


//supprimer un utilisateur (admin uniquement)

exports.deleteUser = async (req, res) => {
  console.info(`[userController.js] - deleteUser : en cours...`);
  try {
    const { id } = req.params;

    if (parseInt(id) === req.user.idUtilisateur) {
      return res.status(403).json({
        message: 'Vous ne pouvez pas supprimer votre propre compte.'
      });
    }

    const user = await User.findByPk(id);

    if (!user) {
      return res.status(404).json({
        message: 'Utilisateur introuvable.'
      });
    }

    if (user.role === 'ADMIN') {
      const requester = await User.findByPk(req.user.idUtilisateur);
      // Seul un SUPER_ADMIN peut supprimer un autre compte SUPER_ADMIN.
      // Un ADMIN normal peut supprimer d'autres administrateurs, responsables ou collaborateurs.
      if (user.niveauAcces === 'SUPER_ADMIN' && (!requester || requester.niveauAcces !== 'SUPER_ADMIN')) {
        return res.status(403).json({
          message: 'Vous n\'avez pas l\'autorisation de supprimer le compte super-administrateur principal.'
        });
      }
    }

    const { Mission, Affectation, Notification, MouvementEquipement, CompteRendu, MouvementPresence, PresenceJournaliere, Incident, HistoriqueActivite } = require('../models');

    // Empêcher la suppression s'il est responsable de missions
    const missions = await Mission.findAll({ where: { responsableId: id } });
    if (missions.length > 0) {
      return res.status(400).json({
        message: 'Impossible de supprimer cet utilisateur car il est responsable d\'une ou plusieurs missions. Veuillez réassigner ces missions avant la suppression.'
      });
    }

    // Supprimer toutes les dépendances pour éviter les erreurs de clés étrangères
    await Affectation.destroy({ where: { collaborateurId: id } });
    await Notification.destroy({ where: { idUtilisateur: id } });
    await MouvementEquipement.destroy({ where: { idUtilisateur: id } });
    await CompteRendu.destroy({ where: { idUtilisateur: id } });
    await MouvementPresence.destroy({ where: { idUtilisateur: id } });
    if (PresenceJournaliere) {
      await PresenceJournaliere.destroy({ where: { idUtilisateur: id } });
    }
    await Incident.destroy({ where: { idUtilisateur: id } });
    if (HistoriqueActivite) {
      await HistoriqueActivite.destroy({ where: { idUtilisateur: id } });
    }

    await user.destroy();

    res.json({
      message: 'Utilisateur supprimé avec succès.'
    });

  } catch (error) {
    res.status(500).json({
      message: 'Erreur serveur',
      error: error.message
    });
  }
};

// src/controllers/userController.js

exports.updateMe = async (req, res) => {
  console.info(`[userController.js] - updateMe : en cours...`);
  try {
    const { email, telephone, nom, prenom, departement, poste } = req.body;

    const user = await User.findByPk(req.user.idUtilisateur);

    if (!user) {
      if (req.file && fs.existsSync(req.file.path)) {
        fs.unlinkSync(req.file.path);
      }
      return res.status(404).json({
        message: 'Utilisateur introuvable.',
      });
    }

    const updateData = {};

    // ─── MISE À JOUR DE L'EMAIL ───
    if (email && email !== user.email) {
      const existingUser = await User.findOne({ where: { email } });
      if (existingUser) {
        if (req.file && fs.existsSync(req.file.path)) {
          fs.unlinkSync(req.file.path);
        }
        return res.status(400).json({
          message: 'Cet email est déjà utilisé.',
        });
      }
      updateData.email = email;
    }

    // ─── MISE À JOUR DES AUTRES CHAMPS ───
    if (telephone !== undefined && telephone !== user.telephone) {
      updateData.telephone = telephone;
    }
    if (nom !== undefined && nom !== user.nom) {
      updateData.nom = nom;
    }
    if (prenom !== undefined && prenom !== user.prenom) {
      updateData.prenom = prenom;
    }
    if (departement !== undefined && departement !== user.departement) {
      updateData.departement = departement;
    }
    if (poste !== undefined && poste !== user.poste) {
      updateData.poste = poste;
    }

    // ─── MISE À JOUR DE L'AVATAR ───
    if (req.file) {
      // supprimer l'ancien avatar local s'il existe
      if (user.avatarUri && user.avatarUri.startsWith('/uploads/')) {
        const oldPath = path.join(__dirname, '..', '..', user.avatarUri);
        if (fs.existsSync(oldPath)) {
          fs.unlinkSync(oldPath);
        }
      }
      updateData.avatarUri = `/uploads/profiles/${req.file.filename}`;
    }

    // ─── AUCUNE MODIFICATION ───
    if (Object.keys(updateData).length === 0) {
      return res.status(200).json({
        message: 'Aucune information à mettre à jour.',
        user: {
          idUtilisateur: user.idUtilisateur,
          nom: user.nom,
          prenom: user.prenom,
          email: user.email,
          role: user.role,
          telephone: user.telephone,
          avatarUri: user.avatarUri,
        },
      });
    }

    await user.update(updateData);

    const { enregistrerActivite } = require('../services/auditService');
    const auteurModif = (req.user && (`${req.user.prenom || ''} ${req.user.nom || ''}`.trim() || req.user.email)) || 'Administrateur';
    await enregistrerActivite({
      idUtilisateur: user.idUtilisateur,
      action: 'MODIFICATION_PROFIL',
      description: `Profil et compétences mis à jour par ${auteurModif}`,
      typeEntite: 'USER',
      idEntite: user.idUtilisateur,
    });

    res.json({
      message: 'Profil mis à jour avec succès.',
      user: {
        idUtilisateur: user.idUtilisateur,
        nom: user.nom,
        prenom: user.prenom,
        email: user.email,
        role: user.role,
        telephone: user.telephone,
        avatarUri: user.avatarUri,
      },
    });

  } catch (error) {
    console.error(error);

    if (req.file && fs.existsSync(req.file.path)) {
      fs.unlinkSync(req.file.path);
    }

    res.status(500).json({
      message: 'Erreur serveur',
      error: error.message,
    });
  }
};

exports.changePassword = async (req, res) => {
  console.info(`[userController.js] - changePassword : en cours...`);
  try {
    const { currentPassword, newPassword } = req.body;
    const user = await User.findByPk(req.user.idUtilisateur);

    if (!user) {
      return res.status(404).json({ message: 'Utilisateur introuvable.' });
    }

    const isMatch = await bcrypt.compare(currentPassword, user.password);
    if (!isMatch) {
      return res.status(400).json({ message: 'L\'ancien mot de passe est incorrect.' });
    }

    if (newPassword.length < 8) {
      return res.status(400).json({ message: 'Le mot de passe doit contenir au moins 8 caractères.' });
    }

    const hashedPassword = await bcrypt.hash(newPassword, 10);
    await user.update({ password: hashedPassword });

    res.json({ message: 'Mot de passe mis à jour avec succès.' });
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Erreur serveur', error: error.message });
  }
};

// Récupérer les 5 dernières activités d'un utilisateur (Audit)
exports.getUserActivities = async (req, res) => {
  try {
    const { id } = req.params;
    const { HistoriqueActivite } = require('../models');

    const activites = await HistoriqueActivite.findAll({
      where: { idUtilisateur: id },
      order: [['createdAt', 'DESC']],
      limit: 5,
    });

    res.json(activites);
  } catch (error) {
    console.error('Erreur getUserActivities:', error);
    res.status(500).json({ message: 'Erreur serveur', error: error.message });
  }
};