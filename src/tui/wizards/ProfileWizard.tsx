import React from 'react';
import type { Profile, ProfileModelSettings, Provider } from '../../config/schema.js';
import { ProfileEditor, type ProfileEditorResult } from '../components/ProfileEditor.js';

interface ProfileWizardProps {
  providers: Provider[];
  profiles: Profile[];
  onDone: (result: {
    name: string;
    models: ProfileEditorResult['models'];
    modelSettings?: ProfileModelSettings;
  }) => Promise<void>;
  onCancel: () => void;
}

export function ProfileWizard({
  providers,
  profiles,
  onDone,
  onCancel,
}: ProfileWizardProps): React.JSX.Element {
  return (
    <ProfileEditor
      mode="create"
      providers={providers}
      profiles={profiles}
      onSave={onDone}
      onCancel={onCancel}
    />
  );
}
