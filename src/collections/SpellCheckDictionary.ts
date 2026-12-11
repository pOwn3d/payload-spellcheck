/**
 * SpellCheckDictionary collection.
 * Stores custom dictionary words managed from the admin UI.
 * One document per word — simple, queryable, no JSON blob.
 */

import type { CollectionConfig } from 'payload'
import type { SpellCheckPluginConfig } from '../types.js'
import { createAccessGuard, type AccessGuardRequest } from '../endpoints/access.js'

export function createSpellCheckDictionaryCollection(
  pluginConfig?: SpellCheckPluginConfig,
  /** Auth collection of the admin accounts, which are the ones adding words */
  adminCollection = 'users',
): CollectionConfig {
  // Same gate as the endpoints — see SpellCheckResults for the rationale.
  // The dictionary silences spellcheck findings, so write access to it is a way
  // to hide mistakes from everyone; it belongs to the same trust level.
  // The guard also checks that the user authenticated against the admin
  // collection (config.admin.user): an account of a front-office auth
  // collection carrying role:'admin' in ITS OWN collection used to pass.
  const guard = createAccessGuard(pluginConfig)
  const allow = ({ req }: { req: AccessGuardRequest }): boolean => guard.isAllowed(req)

  return {
    slug: 'spellcheck-dictionary',
    admin: {
      hidden: true,
    },
    access: {
      read: allow,
      create: allow,
      update: allow,
      delete: allow,
    },
    hooks: {
      beforeValidate: [
        ({ data }) => {
          if (data?.word && typeof data.word === 'string') {
            data.word = data.word.trim().toLowerCase()
          }
          return data
        },
      ],
    },
    fields: [
      {
        name: 'word',
        type: 'text',
        required: true,
        unique: true,
        index: true,
        maxLength: 100,
        admin: {
          description: 'Dictionary word (auto-lowercased, max 100 chars)',
        },
      },
      {
        name: 'addedBy',
        type: 'relationship',
        relationTo: adminCollection,
        // Only the plugin's own endpoint (`overrideAccess: true`) chooses it. The
        // list endpoint reveals the author's name and email, so a caller who
        // could write this field could look up any account by id.
        access: {
          create: () => false,
          update: () => false,
        },
        admin: {
          description: 'User who added this word',
        },
      },
    ],
  }
}
