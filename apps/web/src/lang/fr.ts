/** Messages « fr ». Fichier généré — ne pas modifier à la main. */
import type { Catalogue } from './types.js'

const $fmt1 = new Intl.NumberFormat('fr')
const $fmt2 = new Intl.PluralRules('fr')

const messages: Catalogue = {
  app: {
    nom: 'Release Hub',
    serveurs: 'Serveurs',
    galerie: 'Galerie',
    chargement: 'Chargement…',
    connexion: 'Se connecter avec Discord',
    deconnexion: 'Déconnexion',
    pied: 'Discord Release & Screenshot Hub — construit avec speedster-js',
    erreur: ($v) => `Erreur : ${$v.message}`,
  },
  accueil: {
    titre: 'Vos serveurs Discord',
    intro: 'Choisissez un serveur pour régler les salons, les rôles à notifier et les projets suivis. Les changements s\'appliquent immédiatement, sans redémarrer le bot.',
    anonyme: 'Connectez-vous avec Discord pour gérer les serveurs dont vous avez la permission « Gérer le serveur ».',
    aucun: 'Aucun serveur où vous avez la permission « Gérer le serveur ».',
    configurer: 'Configurer',
    inviter: 'Inviter le bot',
    absent: 'Bot absent',
  },
  serveur: {
    titre: ($v) => `Abonnements — ${$v.nom}`,
    retour: 'Tous les serveurs',
    aide: 'Chaque ligne envoie un type d\'événement d\'un projet dans un salon. Le projet « * » suit tous les projets.',
    projet: 'Projet',
    type: 'Événement',
    salon: 'Salon',
    role: 'Rôle à mentionner',
    actif: 'Actif',
    modele: 'Modèle JSON',
    modeleAide: 'Optionnel. Clés : title, description, content, color. Variables : {project}, {version}, {title}, {changelog}, {commit}.',
    aucunRole: 'Aucun',
    ajouter: 'Ajouter un abonnement',
    retirer: 'Retirer',
    enregistrer: 'Enregistrer',
    enregistrement: 'Enregistrement…',
    enregistre: 'Enregistré — appliqué dès le prochain webhook.',
    vide: 'Aucun abonnement pour l\'instant.',
    ligne: ($v) => `Abonnement ${$v.n}`,
    release: 'Release',
    screenshot: 'Captures',
    alert: 'Alerte',
  },
  galerie: {
    titre: 'Galerie',
    projet: 'Projet',
    tous: 'Tous',
    version: 'Version',
    nature: 'Nature',
    captures: 'Captures',
    notes: 'Notes de version',
    filtrer: 'Filtrer',
    vide: 'Aucun artefact ne correspond.',
    telecharger: 'Télécharger',
    ouvrir: 'Ouvrir',
    note: 'Note de version',
    total: ($v) => ($v.n === 0 ? 'Aucun résultat' : $fmt2.select($v.n) === 'one' ? `${$fmt1.format($v.n)} résultat` : `${$fmt1.format($v.n)} résultats`),
    precedente: 'Page précédente',
    suivante: 'Page suivante',
    page: ($v) => `Page ${$v.page} sur ${$v.pages}`,
    alt: ($v) => `Capture ${$v.projet} ${$v.version}`,
  },
}

export default messages
