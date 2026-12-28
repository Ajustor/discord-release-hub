/**
 * Interface du catalogue de messages.
 *
 * Générée depuis la langue de référence. C'est ce qui fait d'une clé inexistante ou
 * d'une variable oubliée une erreur de compilation.
 *
 * Fichier généré — ne pas modifier à la main.
 */
export interface Catalogue {
  readonly app: {
    readonly nom: string
    readonly serveurs: string
    readonly galerie: string
    readonly chargement: string
    readonly connexion: string
    readonly deconnexion: string
    readonly pied: string
    readonly erreur: (values: { readonly message: string | number }) => string
    readonly github: string
  }
  readonly accueil: {
    readonly titre: string
    readonly intro: string
    readonly anonyme: string
    readonly aucun: string
    readonly configurer: string
    readonly inviter: string
    readonly absent: string
  }
  readonly serveur: {
    readonly titre: (values: { readonly nom: string | number }) => string
    readonly retour: string
    readonly aide: string
    readonly projet: string
    readonly choisirProjet: string
    readonly tousProjets: string
    readonly groupeDepots: string
    readonly groupeProjets: string
    readonly autreProjet: string
    readonly nomProjet: string
    readonly depotNonBranche: (values: { readonly depot: string | number }) => string
    readonly aideNonBranche: (values: { readonly depot: string | number }) => string
    readonly brancherDepot: string
    readonly branchementEnCours: string
    readonly depotBranche: (values: { readonly depot: string | number }) => string
    readonly depotsIndisponibles: (values: { readonly message: string | number }) => string
    readonly type: string
    readonly salon: string
    readonly salonForum: (values: { readonly nom: string | number }) => string
    readonly role: string
    readonly actif: string
    readonly modele: string
    readonly modeleAide: string
    readonly format: string
    readonly formatEmbed: string
    readonly formatCarte: string
    readonly aucunRole: string
    readonly ajouter: string
    readonly retirer: string
    readonly enregistrer: string
    readonly enregistrement: string
    readonly enregistre: string
    readonly vide: string
    readonly ligne: (values: { readonly n: string | number }) => string
    readonly release: string
    readonly screenshot: string
    readonly alert: string
  }
  readonly galerie: {
    readonly titre: string
    readonly projet: string
    readonly tous: string
    readonly version: string
    readonly nature: string
    readonly captures: string
    readonly notes: string
    readonly filtrer: string
    readonly vide: string
    readonly telecharger: string
    readonly ouvrir: string
    readonly note: string
    readonly total: (values: { readonly n: number }) => string
    readonly precedente: string
    readonly suivante: string
    readonly page: (values: { readonly page: string | number; readonly pages: string | number }) => string
    readonly alt: (values: { readonly projet: string | number; readonly version: string | number }) => string
  }
  readonly github: {
    readonly titre: string
    readonly intro: string
    readonly reserve: string
    readonly sansLien: string
    readonly lienPublic: (values: { readonly url: string | number }) => string
    readonly nonConfigure: string
    readonly creer: string
    readonly installer: string
    readonly reglages: string
    readonly depots: string
    readonly aucunDepot: string
    readonly depot: string
    readonly projet: string
    readonly etat: string
    readonly branche: string
    readonly nonBranche: string
    readonly voirPr: string
    readonly brancher: string
    readonly rebrancher: string
    readonly debrancher: string
    readonly confirmerDebrancher: string
    readonly succes: (values: { readonly projet: string | number }) => string
    readonly supprimer: string
    readonly confirmerSupprimer: string
    readonly slugInvalide: string
    readonly autreAdresse: string
    readonly ouvrirPublique: string
    readonly rechercher: string
    readonly compte: (values: { readonly n: string | number; readonly total: string | number }) => string
    readonly aucunResultat: string
  }
}
