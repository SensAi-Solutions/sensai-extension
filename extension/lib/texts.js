// Every sentence the panel shows (French).
const CHANNELS = { widget: 'Site web', whatsapp: 'WhatsApp', telegram: 'Telegram', email: 'E-mail', voice: 'Appel', pstn: 'Appel', slack: 'Slack' }

export const T = {
  title: 'Registre Sens Ai',
  loginIntro: 'Connectez-vous avec votre compte Sens Ai.',
  email: 'Adresse e-mail', password: 'Mot de passe', signIn: 'Se connecter', signOut: 'Se déconnecter',
  badCredentials: 'Adresse ou mot de passe incorrect.',
  tooManyLogins: 'Trop de tentatives, patientez une minute.',
  network: 'Connexion impossible, réessayez dans un instant.',
  openSheet: 'Ouvrez votre registre Google Sheets dans cet onglet. S’il est déjà ouvert, rechargez la page.',
  pickRow: 'Sélectionnez une ligne du registre.',
  oneRow: 'Sélectionnez une seule ligne.',
  notRegister: 'Cet onglet n’est pas un registre Sens Ai.',
  noRequest: 'Ligne sans demande Sens Ai.',
  gone: 'Demande introuvable ou hors de votre périmètre.',
  noAccess: 'Votre compte Sens Ai n’a pas accès à la boîte de réception. Demandez-le au responsable du compte.',
  tooMany: 'Trop de recherches, patientez une minute.',
  expired: 'Session expirée, reconnectez-vous.',
  unreachable: 'Le registre n’est plus accessible à Sens Ai. Prévenez le responsable de l’établissement.',
  looking: 'Recherche…',
  // the list « À traiter »
  toHandle: 'À traiter',
  toHandleCount: (n, more) => `À traiter (${n}${more ? '+' : ''})`,
  refresh: 'Actualiser',
  more: 'Voir plus',
  refreshing: 'Actualisation…',
  nothing: 'Rien à traiter.',
  notRefreshed: 'Liste non actualisée.',
  notRefreshedRate: 'Liste non actualisée (trop de requêtes) : nouvel essai dans une minute.',
  noName: 'Client sans nom',
  takenBy: (name) => `pris en charge par ${name}`,
  takenByYou: 'pris en charge par vous',
  someone: 'un conseiller',
  channel: (types) => [...new Set(types.map((t) => CHANNELS[t]).filter(Boolean))].join(', '),
  /** A unix time (seconds): the hour today, the day and hour before. */
  when: (sec, now = Date.now()) => {
    const d = new Date(sec * 1000)
    const hour = d.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })
    return d.toDateString() === new Date(now).toDateString() ? hour : `${d.toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' })} ${hour}`
  },
  open: 'Ouvrir',
  resolveShort: 'Résoudre',
  back: '← Retour à la liste',
  // a row's detail and the confirmation
  request: (row) => `Demande Sens Ai — ligne ${row}`,
  resolve: 'Résoudre le fil…',
  nothingToHandle: 'Plus rien à traiter pour ce client.',
  notChecked: 'État non vérifié.',
  notYours: 'Ce client est pris en charge par un autre conseiller.',
  busy: 'Une vérification est déjà en cours, réessayez dans un instant.',
  confirm: (name, mask) => `Résoudre le fil de ${name}${mask ? ` (${mask})` : ''} ? Tous les échanges de ce client seront clos.`,
  thisClient: 'ce client',
  yes: 'Résoudre', no: 'Annuler', resolving: 'Résolution…',
  resolved: 'Fil résolu.',
  resolveFailed: 'La résolution a échoué. Réessayez.',
  changedSince: 'Ce client a écrit, ou a été pris en charge, depuis : rien n’a été résolu.',
  unknownOutcome: 'La résolution n’a pas pu être confirmée : vérifiez la liste relue avant de réessayer.',
  selectionChanged: 'La sélection du registre a changé ou n’a pas pu être relue : rien n’a été résolu.',
}
