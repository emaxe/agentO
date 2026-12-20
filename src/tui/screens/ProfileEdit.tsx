import React from 'react';
import type { Profile, Provider } from '../../config/schema.js';
import { ProfileEditor, type ProfileEditorResult } from '../components/ProfileEditor.js';

interface ProfileEditProps {
  profile: Profile;
  providers: Provider[];
  profiles: Profile[];
  onSave: (result: ProfileEditorResult) => Promise<void>;
  onCancel: () => void;
  startAddingModel?: boolean;
}

export function ProfileEdit({
  profile,
  providers,
  profiles,
  onSave,
  onCancel,
  startAddingModel = false,
}: ProfileEditProps): React.JSX.Element {
  return (
    <ProfileEditor
      mode="edit"
      initialProfile={profile}
      providers={providers}
      profiles={profiles}
      onSave={onSave}
      onCancel={onCancel}
      startAddingModel={startAddingModel}
    />
  );
}
