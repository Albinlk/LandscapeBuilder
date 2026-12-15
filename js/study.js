// Study details shown on the research consent screen.
//
// demo: true runs sessions as a concept demo: the consent screen says plainly that this is not an
// approved study, leaves out researcher, ethics and retention details, and every session and export
// is marked as demo data. Set demo to false and fill in the fields below only when the work becomes
// a formal study with ethics approval; blank fields then show as "[to be filled in]" and the
// consent screen warns the facilitator.
export const STUDY = {
  demo: true,
  title: 'RealTerra concept demo',
  researcher: '', // name of the principal researcher
  institution: '', // e.g. 'Faculty of Architecture, Example University'
  contact: '', // email or phone participants can use later
  ethicsRef: '', // ethics committee approval reference
  minutes: 150, // how long the session takes
  retentionYears: 5, // how long exported data is kept
  storage: '', // where exported data is kept, e.g. 'an encrypted university drive'
  withdrawBy: '', // last date to withdraw after the session, e.g. '31 March 2027'
  reward: '', // optional thank-you, e.g. 'a RM30 voucher'; leave blank if none
};

// Bumped when the consent text changes, so each session records which version was agreed to.
export const CONSENT_VERSION = 2;

const REQUIRED = ['title', 'researcher', 'institution', 'contact', 'ethicsRef', 'storage', 'withdrawBy'];
export const missingStudyFields = () => (STUDY.demo ? [] : REQUIRED.filter((k) => !String(STUDY[k] ?? '').trim()));
