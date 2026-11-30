const { DataTypes } = require('sequelize');
const sequelize = require('../config/database');

const PresenceJournaliere = sequelize.define('PresenceJournaliere', {
  idPresenceJour: {
    type: DataTypes.STRING,
    primaryKey: true,
    defaultValue: DataTypes.UUIDV4
  },
  idUtilisateur: {
    type: DataTypes.INTEGER,
    allowNull: false
  },
  date: {
    type: DataTypes.STRING(10), // YYYY-MM-DD
    allowNull: false
  },
  heureArrivee: {
    type: DataTypes.STRING(10), // HH:mm
    allowNull: true
  },
  heureDepart: {
    type: DataTypes.STRING(10), // HH:mm
    allowNull: true
  },
  statut: {
    type: DataTypes.ENUM('PRESENT', 'RETARD', 'ABSENT'),
    allowNull: false,
    defaultValue: 'ABSENT'
  },
  source: {
    type: DataTypes.ENUM('QR', 'MANUEL', 'CLOTURE_AUTO'),
    allowNull: false,
    defaultValue: 'QR'
  },
  localisation: {
    type: DataTypes.STRING,
    allowNull: true
  },
  justification: {
    type: DataTypes.STRING,
    allowNull: true
  },
  cloturee: {
    type: DataTypes.BOOLEAN,
    allowNull: false,
    defaultValue: false
  }
}, {
  timestamps: true,
  indexes: [
    {
      unique: true,
      fields: ['idUtilisateur', 'date']
    },
    {
      fields: ['date']
    }
  ]
});

module.exports = PresenceJournaliere;
