# UI glossary (English source)

Use these terms in `` t`…` `` / `` msg`…` `` so English stays consistent.
French translations live in `apps/web/locales/fr/messages.po`. German, Spanish, and Portuguese are kept complete in the repository, the same way French is.

| Concept           | English                                                  | Notes                                                                                                                            |
| ----------------- | -------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| Base              | Base                                                     | A set of tables                                                                                                                  |
| Workspace         | Workspace                                                | The level above bases: members and teams. French: espace                                                                         |
| Team              | Team                                                     | A group of one workspace. French: équipe                                                                                         |
| Table             | Table                                                    |                                                                                                                                  |
| Field / column    | Field                                                    | Prefer “field” in chrome; “column” only for SQL/source talk                                                                      |
| Row / record      | Row                                                      | Prefer “row” in the grid                                                                                                         |
| View              | View                                                     | Grid, kanban, calendar, …                                                                                                        |
| Share             | Share                                                    | Public link                                                                                                                      |
| Automation        | Automation                                               |                                                                                                                                  |
| Webhook           | Webhook                                                  |                                                                                                                                  |
| Source            | Source                                                   | External client database                                                                                                         |
| Sync / copy       | Sync, copy                                               | ADR 0034                                                                                                                         |
| Trash             | Trash                                                    | Soft-delete                                                                                                                      |
| Restore point     | Restore point                                            | A whole base kept on the instance for a time; restoring one makes a new base and changes nothing (French: point de restauration) |
| Workbook, sheet   | Workbook, sheet                                          | A spreadsheet file (`.xlsx`) and its pages; each sheet kept becomes a table (French: classeur, feuille)                          |
| Role              | Role                                                     | Owner, editor, commenter, viewer; contributor, validator, reader (French: consultant, not lecteur, which is the viewer)          |
| Instance          | Instance                                                 | The deployment                                                                                                                   |
| Locale / language | Language                                                 | User-facing menu label                                                                                                           |
| Account create    | Add a person                                             | Administration accounts; not “Create account” there                                                                              |
| Program           | Add a program                                            | An account a script, a connector or an assistant acts as (French: programme); not “service account”, “bot”, or “robot”           |
| Account erase     | Delete                                                   | Not “Erase”; confirmation still types the email. “Erased account” stays as the name the trail and signatures keep: it is data    |
| Email             | Email                                                    | The message and the address alike. French: email, never “e-mail”, “courriel”, or “mail”                                          |
| Second factor     | Second factor                                            | Not “two-factor authentication”, “2FA”, or “MFA”                                                                                 |
| Sign-up           | Create an account                                        | “Sign-up” is the noun (sign-up domains); the action is “create an account”, not “sign up” or “register”                          |
| Card              | Card                                                     | A row drawn as a card in the kanban and the gallery (“Add a card”, “Card fields”); a row everywhere else                         |
| Lane              | Lane                                                     | What a kanban's columns are repeated in, one for each value of a second field; not “swimlane” (French: couloir)                  |
| Pivot table       | Pivot table                                              | A dashboard widget; its lines are a field's values, not rows (French: tableau croisé, lignes, colonnes)                          |
| Person field      | Collaborator                                             | The field that holds people of the base; not “user field”                                                                        |
| Invite / grant    | Invite, Add                                              | Prefer the verb people look for                                                                                                  |
| Client database   | Add a source                                             | Not “Declare a source”                                                                                                           |
| SCIM-managed      | Managed by your identity provider                        | Not “Kept by…”; the Provisioning page is labelled “Provisioning (SCIM)”                                                          |
| Admin sections    | People, Security, Connections, Sources, Trails, Instance | Named by task (ROADMAP #49); “Connections” are the services the instance talks to, “Sign-ins” are people signing in              |
| Act as            | Act as this person                                       | An administrator uses another person's rights for a short time. The screen never says “impersonate”                              |

## Tone

- Sentence case for buttons and labels (`Add a row`, not `Add A Row`).
- Named ICU placeholders only (`{count}`, `{name}`).
- English plurals with `plural` / ICU `one` / `other` (and `=0` when needed).
- Do not invent French formula aliases; function names stay `LEN`, `IF`, …
- French: the typographic apostrophe (’), and a non-breaking space before `:` `;` `?` `!` and inside « ». The catalog check refuses the straight apostrophe and an ordinary space there.

## German, Spanish, and Portuguese

Formal address (Sie, usted, and no “você”), Portuguese of Portugal, labels in
the infinitive. Quotation marks are „…“ in German and «…» in the other two,
with no space inside.

| English                            | German                                          | Spanish                                           | Portuguese (Portugal)                               |
| ---------------------------------- | ----------------------------------------------- | ------------------------------------------------- | --------------------------------------------------- |
| base                               | Basis (pl. Basen)                               | base                                              | base                                                |
| workspace                          | Arbeitsbereich                                  | espacio                                           | espaço                                              |
| table                              | Tabelle                                         | tabla                                             | tabela                                              |
| field                              | Feld                                            | campo                                             | campo                                               |
| column (SQL or source only)        | Spalte                                          | columna                                           | coluna                                              |
| row                                | Zeile                                           | fila                                              | linha                                               |
| cell                               | Zelle                                           | celda                                             | célula                                              |
| view                               | Ansicht                                         | vista                                             | vista                                               |
| grid (view)                        | Raster                                          | cuadrícula                                        | grelha                                              |
| kanban / gallery / calendar / form | Kanban / Galerie / Kalender / Formular          | kanban / galería / calendario / formulario        | kanban / galeria / calendário / formulário          |
| dashboard / widget                 | Dashboard / Widget                              | panel / widget                                    | painel / widget                                     |
| pivot table                        | Pivot-Tabelle                                   | tabla dinámica                                    | tabela dinâmica                                     |
| card                               | Karte                                           | tarjeta                                           | cartão                                              |
| lane (kanban)                      | Bahn                                            | carril                                            | faixa                                               |
| to share; a share                  | teilen; Freigabe                                | compartir; enlace compartido                      | partilhar; partilha                                 |
| link (URL), public link            | Link, öffentlicher Link                         | enlace, enlace público                            | link, link público                                  |
| link field, linked row             | Verknüpfungsfeld, verknüpfte Zeile              | campo de vínculo, fila vinculada                  | campo de ligação, linha ligada                      |
| connection                         | Verbindung                                      | conexión                                          | ligação                                             |
| automation                         | Automatisierung                                 | automatización                                    | automatização                                       |
| webhook, token, API                | Webhook, Token, API                             | webhook, token, API                               | webhook, token, API                                 |
| source (client database)           | Quelle                                          | fuente                                            | fonte                                               |
| sync / copy                        | Synchronisierung / Kopie                        | sincronización / copia                            | sincronização / cópia                               |
| trash                              | Papierkorb                                      | papelera                                          | lixo                                                |
| restore point / to restore         | Wiederherstellungspunkt / wiederherstellen      | punto de restauración / restaurar                 | ponto de restauro / restaurar                       |
| backup                             | Sicherung                                       | copia de seguridad                                | cópia de segurança                                  |
| workbook / sheet                   | Arbeitsmappe / Blatt                            | libro / hoja                                      | livro / folha                                       |
| instance                           | Instanz                                         | instancia                                         | instância                                           |
| account / person                   | Konto / Person                                  | cuenta / persona                                  | conta / pessoa                                      |
| program (its account)              | Programm                                        | programa                                          | programa                                            |
| team / group / member              | Team / Gruppe / Mitglied                        | equipo / grupo / miembro                          | equipa / grupo / membro                             |
| role                               | Rolle                                           | rol                                               | papel                                               |
| owner, editor, commenter, viewer   | Eigentümer, Bearbeiter, Kommentator, Betrachter | propietario, editor, comentarista, observador     | proprietário, editor, comentador, observador        |
| contributor, validator, reader     | Mitwirkender, Prüfer, Leser                     | contribuidor, validador, lector                   | contribuidor, validador, leitor                     |
| administrator                      | Administrator                                   | administrador                                     | administrador                                       |
| collaborator (field of people)     | Mitarbeiter                                     | colaborador                                       | colaborador                                         |
| sign in / sign out / a sign-in     | anmelden / abmelden / Anmeldung                 | iniciar sesión / cerrar sesión / inicio de sesión | iniciar sessão / terminar sessão / início de sessão |
| password                           | Passwort                                        | contraseña                                        | palavra-passe                                       |
| second factor / passkey            | zweiter Faktor / Passkey                        | segundo factor / llave de acceso                  | segundo fator / chave de acesso                     |
| recovery code                      | Wiederherstellungscode                          | código de recuperación                            | código de recuperação                               |
| identity provider / single sign-on | Identitätsanbieter / Single Sign-on             | proveedor de identidad / inicio de sesión único   | fornecedor de identidade / início de sessão único   |
| to lock / locked                   | sperren / gesperrt                              | bloquear / bloqueado                              | bloquear / bloqueado                                |
| to seal / sealed row               | versiegeln / versiegelte Zeile                  | sellar / fila sellada                             | selar / linha selada                                |
| signature / to sign                | Signatur / signieren                            | firma / firmar                                    | assinatura / assinar                                |
| status, step (of a circuit)        | Status, Schritt                                 | estado, paso                                      | estado, passo                                       |
| circuit (of statuses)              | Ablauf                                          | circuito                                          | circuito                                            |
| change trail                       | Änderungsprotokoll                              | registro de cambios                               | registo de alterações                               |
| access review                      | Zugriffsprüfung                                 | revisión de accesos                               | revisão de acessos                                  |
| attribute, rule, right             | Attribut, Regel, Recht                          | atributo, regla, derecho                          | atributo, regra, direito                            |
| notice, notification, digest       | Hinweis, Benachrichtigung, Zusammenfassung      | aviso, notificación, resumen                      | aviso, notificação, resumo                          |
| mail / email address               | E-Mail / E-Mail-Adresse                         | correo / dirección de correo                      | e-mail / endereço de e-mail                         |
| file, attachment                   | Datei, Anhang                                   | archivo, adjunto                                  | ficheiro, anexo                                     |
| filter, sort, group                | Filter, Sortierung, Gruppierung                 | filtro, orden, agrupación                         | filtro, ordenação, agrupamento                      |
| formula, rollup, lookup            | Formel, Rollup, Nachschlagefeld                 | fórmula, agregación, búsqueda                     | fórmula, agregação, consulta                        |
| select field, option               | Auswahlfeld, Option                             | campo de selección, opción                        | campo de seleção, opção                             |
| settings                           | Einstellungen                                   | ajustes                                           | definições                                          |
| Administration, Health             | Administration, Zustand                         | Administración, Salud                             | Administração, Saúde                                |
| job, queue                         | Auftrag, Warteschlange                          | tarea, cola                                       | tarefa, fila                                        |
| act as                             | handeln als                                     | actuar como                                       | agir como                                           |
| save / cancel / delete / remove    | speichern / abbrechen / löschen / entfernen     | guardar / cancelar / eliminar / quitar            | guardar / cancelar / eliminar / remover             |
| required / unique / read-only      | erforderlich / eindeutig / schreibgeschützt     | obligatorio / único / solo lectura                | obrigatório / único / só de leitura                 |
