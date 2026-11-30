const { DataTypes } = require('sequelize');
const sequelize = require('../config/database');

const PresenceConfig = sequelize.define('PresenceConfig', {
  idConfig: {
    type: DataTypes.INTEGER,
    primaryKey: true,
    autoIncrement: true
  },
  heureDebut: {
    type: DataTypes.STRING(10),
    allowNull: false,
    defaultValue: '08:00'
  },
  heureFin: {
    type: DataTypes.STRING(10),
    allowNull: false,
    defaultValue: '17:00'
  },
  toleranceRetardMinutes: {
    type: DataTypes.INTEGER,
    allowNull: false,
    defaultValue: 15
  },
  rappelsPointage: {
    type: DataTypes.BOOLEAN,
    allowNull: false,
    defaultValue: true
  },
  exigerLocalisation: {
    type: DataTypes.BOOLEAN,
    allowNull: false,
    defaultValue: true
  },
  autoriserWifi: {
    type: DataTypes.BOOLEAN,
    allowNull: false,
    defaultValue: false
  },
  validiteQR: {
    type: DataTypes.STRING,
    allowNull: false,
    defaultValue: '24 heures (journée complète)'
  },
  derniereClotureDate: {
    type: DataTypes.STRING(10),
    allowNull: true
  }
}, {
  timestamps: true
});

module.exports = PresenceConfig;
