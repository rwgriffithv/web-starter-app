export interface SpeechPhraseProfileOption {
  id: string;
  label: string;
}

export interface SpeechPhraseProfile {
  id: string;
  label: string;
  enabled: boolean;
  phrases: string[];
}

export interface SpeechSettingDefinition {
  key: string;
  label: string;
  type: "int" | "float";
  default: number;
  min: number;
  max: number;
  unit?: string;
}

export interface SpeechSettings {
  settings: Record<string, number>;
  definitions: SpeechSettingDefinition[];
}

export interface ActiveInterruptProfile {
  raw: string | null;
  id: string | null;
}

export interface SpeechSiteData {
  configured: boolean;
  managementConfigured: boolean;
  activeProfile: ActiveInterruptProfile;
  phraseProfiles: SpeechPhraseProfileOption[];
}

export interface AdminSpeechData {
  managementConfigured: boolean;
  active: ActiveInterruptProfile;
  activeAvailable: boolean;
  settings: SpeechSettings | null;
  profiles: SpeechPhraseProfile[] | null;
}

export interface SpeechPhraseProfileInput {
  label: string;
  enabled: boolean;
  phrases: string[];
}
