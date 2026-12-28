/**
 * Catalogue de messages. Fichier généré — ne pas modifier à la main.
 *
 * La langue de référence est incluse dans le bundle principal : le premier affichage
 * n'attend rien. Les autres sont chargées à la demande, une par morceau.
 */
import { signal } from '@ajustor/speedster'
import fr from './fr.js'
import type { Catalogue } from './types.js'

export type { Catalogue } from './types.js'

export type LocaleCode = 'fr'

const loaders: Readonly<Record<string, () => Promise<{ default: Catalogue }>>> = {

}

const active = signal<Catalogue>(fr)
const current = signal<LocaleCode>('fr')

export const locale = {
  /** Langue active. Lecture réactive. */
  code: (): LocaleCode => current(),

  /**
   * Charge et active une langue.
   *
   * Les deux écritures sont regroupées d'office : l'affichage ne passe jamais par
   * un état où la langue et le catalogue se contredisent.
   */
  async set(next: LocaleCode): Promise<void> {
    if (next === current.peek()) return
    const loader = loaders[next]
    active.set(loader === undefined ? fr : (await loader()).default)
    current.set(next)
  },
}

export const t: Catalogue = {
  app: {
    get nom() {
      return active().app.nom
    },
    get serveurs() {
      return active().app.serveurs
    },
    get galerie() {
      return active().app.galerie
    },
    get chargement() {
      return active().app.chargement
    },
    get connexion() {
      return active().app.connexion
    },
    get deconnexion() {
      return active().app.deconnexion
    },
    get pied() {
      return active().app.pied
    },
    erreur: (...values) => active().app.erreur(...values),
    get github() {
      return active().app.github
    },
  },
  accueil: {
    get titre() {
      return active().accueil.titre
    },
    get intro() {
      return active().accueil.intro
    },
    get anonyme() {
      return active().accueil.anonyme
    },
    get aucun() {
      return active().accueil.aucun
    },
    get configurer() {
      return active().accueil.configurer
    },
    get inviter() {
      return active().accueil.inviter
    },
    get absent() {
      return active().accueil.absent
    },
  },
  serveur: {
    titre: (...values) => active().serveur.titre(...values),
    get retour() {
      return active().serveur.retour
    },
    get aide() {
      return active().serveur.aide
    },
    get projet() {
      return active().serveur.projet
    },
    get choisirProjet() {
      return active().serveur.choisirProjet
    },
    get tousProjets() {
      return active().serveur.tousProjets
    },
    get groupeDepots() {
      return active().serveur.groupeDepots
    },
    get groupeProjets() {
      return active().serveur.groupeProjets
    },
    get autreProjet() {
      return active().serveur.autreProjet
    },
    get nomProjet() {
      return active().serveur.nomProjet
    },
    depotNonBranche: (...values) => active().serveur.depotNonBranche(...values),
    aideNonBranche: (...values) => active().serveur.aideNonBranche(...values),
    get brancherDepot() {
      return active().serveur.brancherDepot
    },
    get branchementEnCours() {
      return active().serveur.branchementEnCours
    },
    depotBranche: (...values) => active().serveur.depotBranche(...values),
    depotsIndisponibles: (...values) => active().serveur.depotsIndisponibles(...values),
    get type() {
      return active().serveur.type
    },
    get salon() {
      return active().serveur.salon
    },
    salonForum: (...values) => active().serveur.salonForum(...values),
    get role() {
      return active().serveur.role
    },
    get actif() {
      return active().serveur.actif
    },
    get modele() {
      return active().serveur.modele
    },
    get modeleAide() {
      return active().serveur.modeleAide
    },
    get format() {
      return active().serveur.format
    },
    get formatEmbed() {
      return active().serveur.formatEmbed
    },
    get formatCarte() {
      return active().serveur.formatCarte
    },
    get aucunRole() {
      return active().serveur.aucunRole
    },
    get ajouter() {
      return active().serveur.ajouter
    },
    get retirer() {
      return active().serveur.retirer
    },
    get enregistrer() {
      return active().serveur.enregistrer
    },
    get enregistrement() {
      return active().serveur.enregistrement
    },
    get enregistre() {
      return active().serveur.enregistre
    },
    get vide() {
      return active().serveur.vide
    },
    ligne: (...values) => active().serveur.ligne(...values),
    get release() {
      return active().serveur.release
    },
    get screenshot() {
      return active().serveur.screenshot
    },
    get alert() {
      return active().serveur.alert
    },
  },
  galerie: {
    get titre() {
      return active().galerie.titre
    },
    get projet() {
      return active().galerie.projet
    },
    get tous() {
      return active().galerie.tous
    },
    get version() {
      return active().galerie.version
    },
    get nature() {
      return active().galerie.nature
    },
    get captures() {
      return active().galerie.captures
    },
    get notes() {
      return active().galerie.notes
    },
    get filtrer() {
      return active().galerie.filtrer
    },
    get vide() {
      return active().galerie.vide
    },
    get telecharger() {
      return active().galerie.telecharger
    },
    get ouvrir() {
      return active().galerie.ouvrir
    },
    get note() {
      return active().galerie.note
    },
    total: (...values) => active().galerie.total(...values),
    get precedente() {
      return active().galerie.precedente
    },
    get suivante() {
      return active().galerie.suivante
    },
    page: (...values) => active().galerie.page(...values),
    alt: (...values) => active().galerie.alt(...values),
  },
  github: {
    get titre() {
      return active().github.titre
    },
    get intro() {
      return active().github.intro
    },
    get reserve() {
      return active().github.reserve
    },
    get sansLien() {
      return active().github.sansLien
    },
    lienPublic: (...values) => active().github.lienPublic(...values),
    get nonConfigure() {
      return active().github.nonConfigure
    },
    get creer() {
      return active().github.creer
    },
    get installer() {
      return active().github.installer
    },
    get reglages() {
      return active().github.reglages
    },
    get depots() {
      return active().github.depots
    },
    get aucunDepot() {
      return active().github.aucunDepot
    },
    get depot() {
      return active().github.depot
    },
    get projet() {
      return active().github.projet
    },
    get etat() {
      return active().github.etat
    },
    get branche() {
      return active().github.branche
    },
    get nonBranche() {
      return active().github.nonBranche
    },
    get voirPr() {
      return active().github.voirPr
    },
    get brancher() {
      return active().github.brancher
    },
    get rebrancher() {
      return active().github.rebrancher
    },
    get debrancher() {
      return active().github.debrancher
    },
    get confirmerDebrancher() {
      return active().github.confirmerDebrancher
    },
    succes: (...values) => active().github.succes(...values),
    get supprimer() {
      return active().github.supprimer
    },
    get confirmerSupprimer() {
      return active().github.confirmerSupprimer
    },
    get slugInvalide() {
      return active().github.slugInvalide
    },
    get autreAdresse() {
      return active().github.autreAdresse
    },
    get ouvrirPublique() {
      return active().github.ouvrirPublique
    },
    get rechercher() {
      return active().github.rechercher
    },
    compte: (...values) => active().github.compte(...values),
    get aucunResultat() {
      return active().github.aucunResultat
    },
  },
}
