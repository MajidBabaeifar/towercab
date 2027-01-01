# Changelog

## [5.0.0](https://github.com/MajidBabaeifar/towercab/compare/v4.0.0...v5.0.0) (2027-01-01)


### ⚠ BREAKING CHANGES

* agents on Claude Code no longer load your own instructions, skills, hooks, plugins, memory and default model. Set `personal_setup: true` on an agent, or in `settings.yaml` for all, to load them.

### Features

* a merge on GitHub approves the item ([#388](https://github.com/MajidBabaeifar/towercab/issues/388)) ([130b8f0](https://github.com/MajidBabaeifar/towercab/commit/130b8f06697d4ca5d6b6d386235480e9ea224e8d))
* agents can work in Claude's cloud, and on other people's projects ([#390](https://github.com/MajidBabaeifar/towercab/issues/390)) ([1c3f970](https://github.com/MajidBabaeifar/towercab/commit/1c3f970be5562b3a6e1beda4dfa856e8715f068a))
* change several repositories in one item ([#372](https://github.com/MajidBabaeifar/towercab/issues/372)) ([d9ea8c9](https://github.com/MajidBabaeifar/towercab/commit/d9ea8c98537cebbf16d899790b394a6437282774))
* **cli:** flow check on every pull request ([#356](https://github.com/MajidBabaeifar/towercab/issues/356)) ([1d27466](https://github.com/MajidBabaeifar/towercab/commit/1d27466b1ffb3652db097ad949f27685f4d20cc8))
* combine parallel changes before the review ([#387](https://github.com/MajidBabaeifar/towercab/issues/387)) ([28f655f](https://github.com/MajidBabaeifar/towercab/commit/28f655f9b23bbc9185a23b77916caa1ad3e779b7))
* findings of failed checks without a log ([#383](https://github.com/MajidBabaeifar/towercab/issues/383)) ([c87c431](https://github.com/MajidBabaeifar/towercab/commit/c87c431bd8a4179ab13c7d0b4d1c930db21f00d8))
* **flow:** plain flow format, version 3 ([#357](https://github.com/MajidBabaeifar/towercab/issues/357)) ([5712d03](https://github.com/MajidBabaeifar/towercab/commit/5712d030d23ef4d236e9179e16498c432aa4e517))
* **flow:** schedules in version 3 ([#358](https://github.com/MajidBabaeifar/towercab/issues/358)) ([5a93fe8](https://github.com/MajidBabaeifar/towercab/commit/5a93fe8b16692f13aeb821594ea1263f4115738a))
* keep the server running when its starter closes ([#381](https://github.com/MajidBabaeifar/towercab/issues/381)) ([aa7eeb8](https://github.com/MajidBabaeifar/towercab/commit/aa7eeb8a47be414062080717a0fcf0ca03c59efc))
* **metrics:** see how each step of a flow is doing ([#359](https://github.com/MajidBabaeifar/towercab/issues/359)) ([91bc913](https://github.com/MajidBabaeifar/towercab/commit/91bc913a6c0c4d3b6d14d5fc547ea74a5ad6e90b))
* most important work starts first ([#384](https://github.com/MajidBabaeifar/towercab/issues/384)) ([52a3661](https://github.com/MajidBabaeifar/towercab/commit/52a36612637669439c0ee426218a33245bedf108))
* offer metrics to your own Grafana ([#374](https://github.com/MajidBabaeifar/towercab/issues/374)) ([de76567](https://github.com/MajidBabaeifar/towercab/commit/de765675e3795ae531ba7401c87fb6915468a514))
* open, copy and download an item's artifacts ([#379](https://github.com/MajidBabaeifar/towercab/issues/379)) ([a1d91e5](https://github.com/MajidBabaeifar/towercab/commit/a1d91e5cdd3c8e92a46a8951a1d3df69704c674b))
* raise the open app window on a second start ([#375](https://github.com/MajidBabaeifar/towercab/issues/375)) ([9728505](https://github.com/MajidBabaeifar/towercab/commit/9728505700e50756bbf087be4606889ba6e79d29))
* run an item after others ([#370](https://github.com/MajidBabaeifar/towercab/issues/370)) ([eb5d704](https://github.com/MajidBabaeifar/towercab/commit/eb5d704cfe5fc10b2f054bce512ea5c666ed9c2b))
* **safety:** sandbox for agents ([#351](https://github.com/MajidBabaeifar/towercab/issues/351)) ([6241302](https://github.com/MajidBabaeifar/towercab/commit/6241302e3e9218d8bcdbcf5112198b2c0fb275e8))
* start agents without the personal setup ([#391](https://github.com/MajidBabaeifar/towercab/issues/391)) ([1a659bf](https://github.com/MajidBabaeifar/towercab/commit/1a659bf641130b767c13deab13ddce685c763652))
* tell a busy agent from a stuck one ([#386](https://github.com/MajidBabaeifar/towercab/issues/386)) ([03227a6](https://github.com/MajidBabaeifar/towercab/commit/03227a6f328779f6c02490527b083a38a2ad4c99))
* tell a ticket's source what happened to its item ([#382](https://github.com/MajidBabaeifar/towercab/issues/382)) ([1fb80b2](https://github.com/MajidBabaeifar/towercab/commit/1fb80b2708ea270c8baf4b1cd2a7572ea5fd7463))
* the icon on Linux shows how many items need you ([#392](https://github.com/MajidBabaeifar/towercab/issues/392)) ([3039e48](https://github.com/MajidBabaeifar/towercab/commit/3039e4807542c14e264b6596e5113dc6538c062a))
* **ui:** calm page, fewer words, shareable views ([#373](https://github.com/MajidBabaeifar/towercab/issues/373)) ([fb1b5b5](https://github.com/MajidBabaeifar/towercab/commit/fb1b5b50203c7ac0122f467a929e3633fb478d55))
* **ui:** full titles when picking what an item runs after ([#376](https://github.com/MajidBabaeifar/towercab/issues/376)) ([2213774](https://github.com/MajidBabaeifar/towercab/commit/2213774e7ba469f52e04511e4ecd8fd26983387d))
* **ui:** group changes by repository ([#377](https://github.com/MajidBabaeifar/towercab/issues/377)) ([31c0453](https://github.com/MajidBabaeifar/towercab/commit/31c0453b0a59f908efb64bd47806e2f9adf2a704))
* **ui:** Observability tab shows where a flow is stuck and why ([#371](https://github.com/MajidBabaeifar/towercab/issues/371)) ([89f3bcd](https://github.com/MajidBabaeifar/towercab/commit/89f3bcd06adf5f090ddc7ab65c992b665f6b10c1))
* **ui:** readable conversation with an agent on the Overview and History ([#367](https://github.com/MajidBabaeifar/towercab/issues/367)) ([f041dcc](https://github.com/MajidBabaeifar/towercab/commit/f041dccceb490aa8efccd1c3491f304ada2fc61f))
* **ui:** show the CPU and memory Towercab itself uses over time ([#369](https://github.com/MajidBabaeifar/towercab/issues/369)) ([6515019](https://github.com/MajidBabaeifar/towercab/commit/65150194b11ecb0bc3d0cadc9ca15bb7050920e5))
* work can wait for a ticket without an item ([#380](https://github.com/MajidBabaeifar/towercab/issues/380)) ([cce43b1](https://github.com/MajidBabaeifar/towercab/commit/cce43b17138d0281985d1f601929820dd1d7ef40))


### Bug Fixes

* a ticket with a finished item counts as finished ([#385](https://github.com/MajidBabaeifar/towercab/issues/385)) ([9256229](https://github.com/MajidBabaeifar/towercab/commit/9256229290b5e905367552c4483f8f24d20a7d01))
* **app:** open the browser and say why when the window cannot start ([#363](https://github.com/MajidBabaeifar/towercab/issues/363)) ([2f15ef7](https://github.com/MajidBabaeifar/towercab/commit/2f15ef7e1f5197469488f631973b94ca5d07e3cb))
* **app:** Towercab's own icon and name on Linux ([#364](https://github.com/MajidBabaeifar/towercab/issues/364)) ([6dc1e20](https://github.com/MajidBabaeifar/towercab/commit/6dc1e20870a24e3d72d839c21bcdef381f97795e))
* **deps:** domutils 4.1 for its advisories ([#352](https://github.com/MajidBabaeifar/towercab/issues/352)) ([7d143c4](https://github.com/MajidBabaeifar/towercab/commit/7d143c4334856813f49bb9a5f83972be35ba328d))
* remove files added by mistake with the licence change ([#349](https://github.com/MajidBabaeifar/towercab/issues/349)) ([af5d536](https://github.com/MajidBabaeifar/towercab/commit/af5d536174103ac085867e7cb40d6b23492fd4b4))
* **safety:** sandbox test survives a read-only home ([#353](https://github.com/MajidBabaeifar/towercab/issues/353)) ([08e46f1](https://github.com/MajidBabaeifar/towercab/commit/08e46f1f44ddaf6d53f0c491e4f05761a9b67b9e))
* **sessions:** permission prompt stays in Needs you while on screen ([#360](https://github.com/MajidBabaeifar/towercab/issues/360)) ([aca6554](https://github.com/MajidBabaeifar/towercab/commit/aca65543a216b2c1a3f868d79da31fd0507f932e))
* **sources:** load a changed plugin again without a restart ([#365](https://github.com/MajidBabaeifar/towercab/issues/365)) ([836ceef](https://github.com/MajidBabaeifar/towercab/commit/836ceef811e363e31eb4e86a58ee5a3257ce4c71))
* step timer and repository sync survive breaks, cancels and slow downloads ([#362](https://github.com/MajidBabaeifar/towercab/issues/362)) ([5619acb](https://github.com/MajidBabaeifar/towercab/commit/5619acb6881ec3842e476a2bd6a7e29bd49066f8))


### Performance Improvements

* use far less CPU and memory while agents work ([#368](https://github.com/MajidBabaeifar/towercab/issues/368)) ([79e808e](https://github.com/MajidBabaeifar/towercab/commit/79e808e5fee4b56f8f99a69f725b15971038f22c))

## [4.0.0](https://github.com/MajidBabaeifar/towercab/compare/v3.0.0...v4.0.0) (2026-12-22)


### ⚠ BREAKING CHANGES

* Towercab 4, run your agents from one page ([#346](https://github.com/MajidBabaeifar/towercab/issues/346))

### Features

* **jira:** jira ticket intents ([#341](https://github.com/MajidBabaeifar/towercab/issues/341)) ([b52ec7c](https://github.com/MajidBabaeifar/towercab/commit/b52ec7c1bf32b838899f5f8ff11e16881f02b9b1))
* **loop:** one intent per repo past plan, clear the route ([#344](https://github.com/MajidBabaeifar/towercab/issues/344)) ([55de9ef](https://github.com/MajidBabaeifar/towercab/commit/55de9ef0c4dc2c68d8d3b8510d7babf8df8bd26f))
* **sources:** schedule sources create recurring items ([#347](https://github.com/MajidBabaeifar/towercab/issues/347)) ([4755573](https://github.com/MajidBabaeifar/towercab/commit/4755573fc8d945b6d93ead34e605346a92e4641b))
* Towercab 4, run your agents from one page ([#346](https://github.com/MajidBabaeifar/towercab/issues/346)) ([9298300](https://github.com/MajidBabaeifar/towercab/commit/9298300a2aa6f212dddb6d0674a89c3411b73db5))


### Bug Fixes

* **ui:** hide waiting intents, group tool calls, cache intents list ([#345](https://github.com/MajidBabaeifar/towercab/issues/345)) ([28c8477](https://github.com/MajidBabaeifar/towercab/commit/28c8477e320c3652ef1abc689bd0c592ce883f95))

## [3.0.0](https://github.com/MajidBabaeifar/towercab/compare/v2.0.0...v3.0.0) (2026-11-20)


### ⚠ BREAKING CHANGES

* **ui:** chat-first ui ([#339](https://github.com/MajidBabaeifar/towercab/issues/339))
* **pipeline:** locked-down sandbox ([#229](https://github.com/MajidBabaeifar/towercab/issues/229))

### Features

* **autonomy:** autonomy control per intent ([#246](https://github.com/MajidBabaeifar/towercab/issues/246)) ([70ea527](https://github.com/MajidBabaeifar/towercab/commit/70ea527b8ffa2a330b9d3e65db543d9007b4fd2d))
* **autonomy:** owner-only intents ([#227](https://github.com/MajidBabaeifar/towercab/issues/227)) ([a022256](https://github.com/MajidBabaeifar/towercab/commit/a0222567721b5a85b9248b8d543d7fddf9e759db))
* **gitlab:** gitlab ci results ([#309](https://github.com/MajidBabaeifar/towercab/issues/309)) ([3f7b986](https://github.com/MajidBabaeifar/towercab/commit/3f7b98653f7728056badef62aa2118532cfad64b))
* **gitlab:** gitlab pipeline end to end ([#318](https://github.com/MajidBabaeifar/towercab/issues/318)) ([b2a7172](https://github.com/MajidBabaeifar/towercab/commit/b2a7172cf464bdde0bbb60a2869f691fee7f5a9c))
* **gitlab:** gitlab support ([#201](https://github.com/MajidBabaeifar/towercab/issues/201)) ([4517e67](https://github.com/MajidBabaeifar/towercab/commit/4517e672ad8c12ddcae6eaceda3f5a0d1f374e41))
* **intents:** gitLab issues as intents ([#202](https://github.com/MajidBabaeifar/towercab/issues/202)) ([c616de2](https://github.com/MajidBabaeifar/towercab/commit/c616de26dedb1115e40e14ca86968ae7689f5ba1))
* **issues:** check issue labels against intents ([#186](https://github.com/MajidBabaeifar/towercab/issues/186)) ([857042e](https://github.com/MajidBabaeifar/towercab/commit/857042e0522514d007381674dda246b1de7fa196))
* **loop:** build slots free while waiting ([#185](https://github.com/MajidBabaeifar/towercab/issues/185)) ([3d30867](https://github.com/MajidBabaeifar/towercab/commit/3d30867ad5fc83b922eaae0b62d7fbb23b74dcdd))
* **loop:** fast lane build ([#338](https://github.com/MajidBabaeifar/towercab/issues/338)) ([00d5e35](https://github.com/MajidBabaeifar/towercab/commit/00d5e352d0124fd133ebfb88cb104aebbfe8d81c))
* **loop:** machine-sized parallel default ([#198](https://github.com/MajidBabaeifar/towercab/issues/198)) ([2bd12ca](https://github.com/MajidBabaeifar/towercab/commit/2bd12cab7668f50a350f2bf3773bd9374dfa2652))
* **loop:** merge queue per repo ([#295](https://github.com/MajidBabaeifar/towercab/issues/295)) ([227771a](https://github.com/MajidBabaeifar/towercab/commit/227771ac8a8ddee2115bc56c4cbb033c2ea5e68e))
* **loop:** multi-repo landing and rollback ([#334](https://github.com/MajidBabaeifar/towercab/issues/334)) ([c251827](https://github.com/MajidBabaeifar/towercab/commit/c251827029a03876d65b9a9560bc81a24f123f7d))
* **loop:** one build per repo until CI passes ([#195](https://github.com/MajidBabaeifar/towercab/issues/195)) ([d3eb930](https://github.com/MajidBabaeifar/towercab/commit/d3eb930434b39fd06643e9eec4172682aa8e0167))
* **loop:** pause stops all work ([#274](https://github.com/MajidBabaeifar/towercab/issues/274)) ([468d4eb](https://github.com/MajidBabaeifar/towercab/commit/468d4eb0236cac5ac108ba8b8dff7d848ac4151c))
* **loop:** release update channel ([#331](https://github.com/MajidBabaeifar/towercab/issues/331)) ([720127f](https://github.com/MajidBabaeifar/towercab/commit/720127ff3ebbc1449d0d51df5ebd86bef422917c))
* **loop:** start intents while owner waits ([#187](https://github.com/MajidBabaeifar/towercab/issues/187)) ([fbea8dc](https://github.com/MajidBabaeifar/towercab/commit/fbea8dc4845e6c6df61a1854e1962bfe4ea82bf4))
* **loop:** webhook notifications ([#333](https://github.com/MajidBabaeifar/towercab/issues/333)) ([789f8f2](https://github.com/MajidBabaeifar/towercab/commit/789f8f250262d0484fe25e92038789a68e759099))
* **loop:** windows wsl2 support ([#330](https://github.com/MajidBabaeifar/towercab/issues/330)) ([aab65fc](https://github.com/MajidBabaeifar/towercab/commit/aab65fc9c3d37af80bab9c13d210b9f2d4e9d2ad))
* **metrics:** spending limits and cost estimates ([#244](https://github.com/MajidBabaeifar/towercab/issues/244)) ([9388ac4](https://github.com/MajidBabaeifar/towercab/commit/9388ac49719ed6c2355689b4e0b0e7c01f5eb4bf))
* **observer:** improvement observer ([#299](https://github.com/MajidBabaeifar/towercab/issues/299)) ([fe94d7e](https://github.com/MajidBabaeifar/towercab/commit/fe94d7e3ec76ce0e6dad7330b5b0634b58217dd0))
* **pipeline:** a way out of every wait ([#173](https://github.com/MajidBabaeifar/towercab/issues/173)) ([6b55246](https://github.com/MajidBabaeifar/towercab/commit/6b55246ff182c36f24070ff0bfa4c77ff0ac524e))
* **pipeline:** agent-named GitHub comments ([#232](https://github.com/MajidBabaeifar/towercab/issues/232)) ([c2e0104](https://github.com/MajidBabaeifar/towercab/commit/c2e0104d9dc7561b6dbd7a873191479cbf2a8280))
* **pipeline:** batched test access questions ([#189](https://github.com/MajidBabaeifar/towercab/issues/189)) ([b2cb965](https://github.com/MajidBabaeifar/towercab/commit/b2cb9659bfa3072cc425f4eb5cf91d2dc773992c))
* **pipeline:** code scanning alerts in repairs ([#206](https://github.com/MajidBabaeifar/towercab/issues/206)) ([62b0625](https://github.com/MajidBabaeifar/towercab/commit/62b0625820304bafbeced637b3e994c1ab66cd05))
* **pipeline:** failed job logs in repairs ([#211](https://github.com/MajidBabaeifar/towercab/issues/211)) ([61e7bc4](https://github.com/MajidBabaeifar/towercab/commit/61e7bc43ab0d4285a6d3fb925f050b4e7e6644f0))
* **pipeline:** fast lane for intents ([#322](https://github.com/MajidBabaeifar/towercab/issues/322)) ([972ecb3](https://github.com/MajidBabaeifar/towercab/commit/972ecb3d70273deaea94e841b34d372d22d58b37))
* **pipeline:** ignore fixed old secret findings ([#255](https://github.com/MajidBabaeifar/towercab/issues/255)) ([ebaac5e](https://github.com/MajidBabaeifar/towercab/commit/ebaac5ebcbc3ec6424b13ef789342fc082bcc7a7))
* **pipeline:** lighter paths per kind of work ([#321](https://github.com/MajidBabaeifar/towercab/issues/321)) ([4209677](https://github.com/MajidBabaeifar/towercab/commit/420967743152aeca5654008f86113e15b7b0b26b))
* **pipeline:** link new specs from readme ([#237](https://github.com/MajidBabaeifar/towercab/issues/237)) ([ca428db](https://github.com/MajidBabaeifar/towercab/commit/ca428db0c5d8181201c29ce9d415ae18df564ddc))
* **pipeline:** locked-down sandbox ([#229](https://github.com/MajidBabaeifar/towercab/issues/229)) ([a8dabff](https://github.com/MajidBabaeifar/towercab/commit/a8dabffd94db9f759f16fd0350100e1580ea49ea))
* **pipeline:** mechanical merge of additive conflicts ([#235](https://github.com/MajidBabaeifar/towercab/issues/235)) ([2775b3a](https://github.com/MajidBabaeifar/towercab/commit/2775b3a96dfeef9dbcaa0ff6454f1411f5d49095))
* **pipeline:** multi-repo intents ([#190](https://github.com/MajidBabaeifar/towercab/issues/190)) ([b8e362b](https://github.com/MajidBabaeifar/towercab/commit/b8e362b56efb6d53ff7e28f16d63ffc823f53924))
* **pipeline:** multi-run plan builds ([#310](https://github.com/MajidBabaeifar/towercab/issues/310)) ([0bc0f07](https://github.com/MajidBabaeifar/towercab/commit/0bc0f0787c2e4bca4918760ec7962900481a2d06))
* **pipeline:** people part and folded agent part ([#294](https://github.com/MajidBabaeifar/towercab/issues/294)) ([d098005](https://github.com/MajidBabaeifar/towercab/commit/d0980056d99c307ed35064a3d47cd11648b8c8e2))
* **pipeline:** replies to PR comments ([#303](https://github.com/MajidBabaeifar/towercab/issues/303)) ([aab70f2](https://github.com/MajidBabaeifar/towercab/commit/aab70f2a6ace9cbbed507a7e8ae82ffb6643ebb2))
* **pipeline:** sandbox toolchains for rust, go, zig ([#300](https://github.com/MajidBabaeifar/towercab/issues/300)) ([3d0c6c9](https://github.com/MajidBabaeifar/towercab/commit/3d0c6c952cb3fc6c5d8235d4b4c36b858068801d))
* **pipeline:** settle specs after two rounds ([#219](https://github.com/MajidBabaeifar/towercab/issues/219)) ([9f4ca44](https://github.com/MajidBabaeifar/towercab/commit/9f4ca44a4b71f58ab84f6756903d6aba5dbbc447))
* **pipeline:** setup-only secrets ([#329](https://github.com/MajidBabaeifar/towercab/issues/329)) ([32e52c8](https://github.com/MajidBabaeifar/towercab/commit/32e52c833369a70fc983bcdc7efbbd625376562a))
* **pipeline:** specialist reviewers ([#263](https://github.com/MajidBabaeifar/towercab/issues/263)) ([0f9799a](https://github.com/MajidBabaeifar/towercab/commit/0f9799a46cfa1900012d5f7a44e46b9a4f126f62))
* **pipeline:** teammate review before merge ([#193](https://github.com/MajidBabaeifar/towercab/issues/193)) ([f20c7b0](https://github.com/MajidBabaeifar/towercab/commit/f20c7b0143ff2a2e2fd6de4da4e7c75da12c1cf5))
* **pipeline:** unique requirement IDs across open PRs ([#197](https://github.com/MajidBabaeifar/towercab/issues/197)) ([f1e35de](https://github.com/MajidBabaeifar/towercab/commit/f1e35dea2e72a25b10c5728259475d2179de2fc9))
* **pipeline:** wait table access in plans ([#273](https://github.com/MajidBabaeifar/towercab/issues/273)) ([1d4a984](https://github.com/MajidBabaeifar/towercab/commit/1d4a984fa851120d93c398b93d11fc2172325e8d))
* **repo:** apply settings on click ([#261](https://github.com/MajidBabaeifar/towercab/issues/261)) ([48ff8a1](https://github.com/MajidBabaeifar/towercab/commit/48ff8a1df4e44a86c56dc9a503c283f7859f6655))
* **repo:** auto-apply GitHub settings ([#182](https://github.com/MajidBabaeifar/towercab/issues/182)) ([8704d0d](https://github.com/MajidBabaeifar/towercab/commit/8704d0d50c309c3b61f3da7243b3477b8c621fc4))
* **repo:** drafted verifying checks ([#217](https://github.com/MajidBabaeifar/towercab/issues/217)) ([a4b28ec](https://github.com/MajidBabaeifar/towercab/commit/a4b28ecfd49a8838d60f0e098f87e18afcd745d3))
* **repo:** per-repo settings overlay ([#328](https://github.com/MajidBabaeifar/towercab/issues/328)) ([dc80d4d](https://github.com/MajidBabaeifar/towercab/commit/dc80d4d8a4b0e7f33c91410602841dd34ff550fc))
* **repo:** repo readiness checks ([#167](https://github.com/MajidBabaeifar/towercab/issues/167)) ([d1491d0](https://github.com/MajidBabaeifar/towercab/commit/d1491d0b89df5e7dd1d74c5eed5aaa44ecd8c7da))
* **repo:** repo settings in TOWERCAB.md ([#205](https://github.com/MajidBabaeifar/towercab/issues/205)) ([bcd6971](https://github.com/MajidBabaeifar/towercab/commit/bcd69715ddc2b996a41831b5562307a9771152be))
* **repos:** gitHub App install help ([#304](https://github.com/MajidBabaeifar/towercab/issues/304)) ([7e1608d](https://github.com/MajidBabaeifar/towercab/commit/7e1608dd5c3d68ca725808419fc7b7be82e5f6dc))
* **shadow:** telegram shadow assistant ([#224](https://github.com/MajidBabaeifar/towercab/issues/224)) ([863a372](https://github.com/MajidBabaeifar/towercab/commit/863a37228360d8046b1ae32e85f566171d2b6a64))
* **ship:** gitlab deployments adapter ([#316](https://github.com/MajidBabaeifar/towercab/issues/316)) ([4733f14](https://github.com/MajidBabaeifar/towercab/commit/4733f149b334b994b0ecc810a2f6255fbbf35f31))
* **ship:** merge release pull requests ([#180](https://github.com/MajidBabaeifar/towercab/issues/180)) ([3a0d9d3](https://github.com/MajidBabaeifar/towercab/commit/3a0d9d333327a483804bfd01647b2a77bd34ece6))
* **ship:** owner secret steps ([#188](https://github.com/MajidBabaeifar/towercab/issues/188)) ([3d57e5c](https://github.com/MajidBabaeifar/towercab/commit/3d57e5c1ebb06cbc0bdb510f42b72fe24893e30d))
* **telegram:** act from telegram ([#281](https://github.com/MajidBabaeifar/towercab/issues/281)) ([070b32b](https://github.com/MajidBabaeifar/towercab/commit/070b32b807ca55b372ab2e370df4d96e4c1ae343))
* **telegram:** telegram intent cards ([#293](https://github.com/MajidBabaeifar/towercab/issues/293)) ([8add792](https://github.com/MajidBabaeifar/towercab/commit/8add79229f8540a93c7f069cd61c50e98c8ec48a))
* **ui:** board repo sorting ([#199](https://github.com/MajidBabaeifar/towercab/issues/199)) ([9b9792a](https://github.com/MajidBabaeifar/towercab/commit/9b9792a6b22326a106e920849a03959d2c497377))
* **ui:** chat-first ui ([#339](https://github.com/MajidBabaeifar/towercab/issues/339)) ([a13c97c](https://github.com/MajidBabaeifar/towercab/commit/a13c97c44e330cff9f0dc2ce5d6bfa29fa76f94b))
* **ui:** edit scores and boost ([#302](https://github.com/MajidBabaeifar/towercab/issues/302)) ([4b2e142](https://github.com/MajidBabaeifar/towercab/commit/4b2e142c0e05eee6a453b19d1add83087c813421))
* **ui:** focus tab ([#179](https://github.com/MajidBabaeifar/towercab/issues/179)) ([61f8e78](https://github.com/MajidBabaeifar/towercab/commit/61f8e78a296a59ad5ba8fac54ffa32971e31ecf9))
* **ui:** fold needs-you cards ([#191](https://github.com/MajidBabaeifar/towercab/issues/191)) ([3d04d5f](https://github.com/MajidBabaeifar/towercab/commit/3d04d5f833492a290a45f7ca29e15ba0ab311e3f))
* **ui:** keyboard inbox ([#252](https://github.com/MajidBabaeifar/towercab/issues/252)) ([969632e](https://github.com/MajidBabaeifar/towercab/commit/969632ecc7b62858a3ba6d51cbba6c4a4b6fe9b5))
* **ui:** new intent form with overlap check ([#325](https://github.com/MajidBabaeifar/towercab/issues/325)) ([8be716b](https://github.com/MajidBabaeifar/towercab/commit/8be716bc57f9d861b4fadc35ee31a150caeeabfd))
* **ui:** overview needs-you first ([#233](https://github.com/MajidBabaeifar/towercab/issues/233)) ([9dbccbe](https://github.com/MajidBabaeifar/towercab/commit/9dbccbed933d7939bf9eb29c1a2e852678de2eae))
* **ui:** pause and resume show they are working ([#297](https://github.com/MajidBabaeifar/towercab/issues/297)) ([16de6d1](https://github.com/MajidBabaeifar/towercab/commit/16de6d10a19f3f22236a93ac507cfc01b735be91))
* **ui:** readable board, repo and intent pages ([#313](https://github.com/MajidBabaeifar/towercab/issues/313)) ([c2a5398](https://github.com/MajidBabaeifar/towercab/commit/c2a53982341b30b0992f81cef3548c781357cbad))
* **users:** team sign-in with roles ([#335](https://github.com/MajidBabaeifar/towercab/issues/335)) ([f5fdf39](https://github.com/MajidBabaeifar/towercab/commit/f5fdf39e9bda46e94152df858ce4bf9f4483b14c))


### Bug Fixes

* **events:** truthful release replies ([#196](https://github.com/MajidBabaeifar/towercab/issues/196)) ([8c93f88](https://github.com/MajidBabaeifar/towercab/commit/8c93f883a0d3c2ef7e086d464d42d282d420384b))
* **loop:** bounded shutdown, stale lock cleanup ([#327](https://github.com/MajidBabaeifar/towercab/issues/327)) ([6c6052a](https://github.com/MajidBabaeifar/towercab/commit/6c6052adf8b956b608003e4bf9360570fe7a4ebd))
* **loop:** confirm exits that close open work ([#332](https://github.com/MajidBabaeifar/towercab/issues/332)) ([a22d3ca](https://github.com/MajidBabaeifar/towercab/commit/a22d3cab5b4180ef43ac4b47f059c3078cf004be))
* **loop:** separate limit for owner waits ([#240](https://github.com/MajidBabaeifar/towercab/issues/240)) ([a273d25](https://github.com/MajidBabaeifar/towercab/commit/a273d25a735be23a07df6d4093c172c0f18d841e))
* **loop:** settle hand-closed intents ([#311](https://github.com/MajidBabaeifar/towercab/issues/311)) ([4683c31](https://github.com/MajidBabaeifar/towercab/commit/4683c31a678b8617b817dd018cf68b576b44c9d7))
* **loop:** wait for after dependencies ([#215](https://github.com/MajidBabaeifar/towercab/issues/215)) ([ce18200](https://github.com/MajidBabaeifar/towercab/commit/ce18200b004c6d07af825faf3e78f3a5398b3eb6))
* **pipeline:** any "as written" marks a reference ([#288](https://github.com/MajidBabaeifar/towercab/issues/288)) ([a06c432](https://github.com/MajidBabaeifar/towercab/commit/a06c4327ce22c33cb7ed8918793f1c1f502a2681))
* **pipeline:** deferred outcomes, settings fixes ([#326](https://github.com/MajidBabaeifar/towercab/issues/326)) ([c5192d0](https://github.com/MajidBabaeifar/towercab/commit/c5192d01d72626f11b3546f669155e3feb438e7a))
* **pipeline:** editable tests in repair rounds ([#213](https://github.com/MajidBabaeifar/towercab/issues/213)) ([c5020a8](https://github.com/MajidBabaeifar/towercab/commit/c5020a8a63b2bc223c47a7604f4596c522439bcf))
* **pipeline:** fewer needless owner waits ([#314](https://github.com/MajidBabaeifar/towercab/issues/314)) ([c755674](https://github.com/MajidBabaeifar/towercab/commit/c755674b35cca59b7dd6db0f7ce42eef20a65fc1))
* **pipeline:** keep a worker's work after its question ([#307](https://github.com/MajidBabaeifar/towercab/issues/307)) ([bc4bad6](https://github.com/MajidBabaeifar/towercab/commit/bc4bad6aad5ab37bd990b39a8f9d327f69007943))
* **pipeline:** keep own spec IDs ([#258](https://github.com/MajidBabaeifar/towercab/issues/258)) ([ed7ff0d](https://github.com/MajidBabaeifar/towercab/commit/ed7ff0d3e3a073e1a38baa0a11c5573298d1459a))
* **pipeline:** keep referenced spec IDs ([#270](https://github.com/MajidBabaeifar/towercab/issues/270)) ([8d77fbb](https://github.com/MajidBabaeifar/towercab/commit/8d77fbb9c83e80210593fb1754e75516a19ccf5d))
* **pipeline:** mount node's install so npm resolves ([#296](https://github.com/MajidBabaeifar/towercab/issues/296)) ([3323315](https://github.com/MajidBabaeifar/towercab/commit/332331586fc1b1f86ce7b01c94a6c142c121f8c3))
* **pipeline:** probe that a worker's shell can start ([#306](https://github.com/MajidBabaeifar/towercab/issues/306)) ([899111c](https://github.com/MajidBabaeifar/towercab/commit/899111c027ab5f650929420f06b7062b28a9b722))
* **pipeline:** refuse placeholder plans, name failed checks ([#308](https://github.com/MajidBabaeifar/towercab/issues/308)) ([5897647](https://github.com/MajidBabaeifar/towercab/commit/589764756fce077087367ea1f1bcd56f596f1ac3))
* **ui:** fixture port per checkout ([#323](https://github.com/MajidBabaeifar/towercab/issues/323)) ([3eeff0e](https://github.com/MajidBabaeifar/towercab/commit/3eeff0e78a9f3e238b845c1b4531f4d9c767a664))

## [2.0.0](https://github.com/MajidBabaeifar/towercab/compare/v1.0.0...v2.0.0) (2026-11-05)


### ⚠ BREAKING CHANGES

* **autonomy:** no `a` now means a5, and a4 plans merge without the owner when their risk is low.
* Towercab v2 in TypeScript ([#58](https://github.com/MajidBabaeifar/towercab/issues/58))
* **specs:** Towercab v2 ([#57](https://github.com/MajidBabaeifar/towercab/issues/57))
* **pipeline:** bin/towercab and the Python package are gone; install the Rust binary with cargo install --path . --locked. The Python version stays on branch python.

### Features

* **agents:** review passes, plan files, score sections ([#88](https://github.com/MajidBabaeifar/towercab/issues/88)) ([7fb9173](https://github.com/MajidBabaeifar/towercab/commit/7fb9173ecc5a96f45e7999ad7cf2782e242871a4))
* **autonomy:** a1-a3 wait for my plan review ([#42](https://github.com/MajidBabaeifar/towercab/issues/42)) ([f631182](https://github.com/MajidBabaeifar/towercab/commit/f631182ae4bb008716745a5104e03e829abf86c6))
* **autonomy:** repo caps, gate, spec gate and lower_a ([#30](https://github.com/MajidBabaeifar/towercab/issues/30)) ([e182bf1](https://github.com/MajidBabaeifar/towercab/commit/e182bf159ef72734dcf8007599532dbd684e5edb))
* **autonomy:** risk decides the gates ([#114](https://github.com/MajidBabaeifar/towercab/issues/114)) ([9eb49e9](https://github.com/MajidBabaeifar/towercab/commit/9eb49e9ab9f7c6167947dca395f20b2104c3ce3b))
* **claude:** sandbox_unix_sockets for Ubuntu userns restriction ([#44](https://github.com/MajidBabaeifar/towercab/issues/44)) ([5b5dfbf](https://github.com/MajidBabaeifar/towercab/commit/5b5dfbf3b48ca1def05f68c7c408f0f7780e83dc))
* **cli:** towercab add, migrate and --version ([fa7385f](https://github.com/MajidBabaeifar/towercab/commit/fa7385faf0ff90d6b02bab82b9c9d09e0512f43a))
* **intents:** gitHub issues become scored intents on the queue ([#71](https://github.com/MajidBabaeifar/towercab/issues/71)) ([2f58653](https://github.com/MajidBabaeifar/towercab/commit/2f58653c9ab8d5e80dc02a58198eb5f1b5114010))
* **intents:** Rust crate with the intent store, views and migrate ([b3bb41d](https://github.com/MajidBabaeifar/towercab/commit/b3bb41dbf6b4b7508100cee1662862bfa39eab75))
* **loop:** design and plan the next intents while one builds ([#81](https://github.com/MajidBabaeifar/towercab/issues/81)) ([5f6c99c](https://github.com/MajidBabaeifar/towercab/commit/5f6c99ccf123684d87cdde0f82cd7929317e0de4))
* **loop:** towercab run: state machine, limits, recovery, Telegram, GitHub App ([#29](https://github.com/MajidBabaeifar/towercab/issues/29)) ([1a4a0bd](https://github.com/MajidBabaeifar/towercab/commit/1a4a0bd4a813c7fe76152ae8ab6a5b0e554b9855))
* **maintain:** bands, Western Electric detection, tiers and lessons ([#33](https://github.com/MajidBabaeifar/towercab/issues/33)) ([feb91b9](https://github.com/MajidBabaeifar/towercab/commit/feb91b94e40d450fd167f9c8d8a7124fa7b9f61b))
* **metrics:** OTLP emitter, playbook indicators, towercab telemetry ([#32](https://github.com/MajidBabaeifar/towercab/issues/32)) ([292fbb9](https://github.com/MajidBabaeifar/towercab/commit/292fbb91cf7f05ee29b5c0a7fd056b45d5ad49d0))
* **ops:** Grafana dashboard by playbook stage and Claude telemetry switch ([#25](https://github.com/MajidBabaeifar/towercab/issues/25)) ([7ad35fb](https://github.com/MajidBabaeifar/towercab/commit/7ad35fb3239ff8925de3842e59dcc53560e07793))
* **pipeline:** auto-resolve spec conflicts ([#156](https://github.com/MajidBabaeifar/towercab/issues/156)) ([9b9c1fa](https://github.com/MajidBabaeifar/towercab/commit/9b9c1fa05ccf20ed4d7a057bb9ea2bb04790da11))
* **pipeline:** design to release; Python leaves main ([#31](https://github.com/MajidBabaeifar/towercab/issues/31)) ([c94c2f6](https://github.com/MajidBabaeifar/towercab/commit/c94c2f66cc9417e3c292a0ac64857a98357867c9))
* **pipeline:** Fast checks before publish, the full suite in CI ([#47](https://github.com/MajidBabaeifar/towercab/issues/47)) ([6d75a1e](https://github.com/MajidBabaeifar/towercab/commit/6d75a1e9b55cdab610158e0e578c89fe789001d7))
* **pipeline:** guard existing tests ([#147](https://github.com/MajidBabaeifar/towercab/issues/147)) ([c45d374](https://github.com/MajidBabaeifar/towercab/commit/c45d374310ad3f6c078d29b38c076b1d7d6e61a2))
* **pipeline:** one config file per stage agent ([#74](https://github.com/MajidBabaeifar/towercab/issues/74)) ([5bc28dc](https://github.com/MajidBabaeifar/towercab/commit/5bc28dca944c53971ad510a6524f366ccbbe0449))
* **pipeline:** revise red spec PRs automatically, with failing CI logs in the prompt ([#89](https://github.com/MajidBabaeifar/towercab/issues/89)) ([c050f2d](https://github.com/MajidBabaeifar/towercab/commit/c050f2d9b61f9647944cd3cbfa6824acd7ef4546))
* plain briefs and plain intent titles ([#117](https://github.com/MajidBabaeifar/towercab/issues/117)) ([e23c652](https://github.com/MajidBabaeifar/towercab/commit/e23c652a28b9554ea1f2ce0a086ebf5037c7f70e))
* **priority:** pick order, cutoff and towercab review ([#27](https://github.com/MajidBabaeifar/towercab/issues/27)) ([d6ec216](https://github.com/MajidBabaeifar/towercab/commit/d6ec216d7912605a95464209bfcd9bc53d2b02d7))
* **proof:** proof runs the PR's checks block when the PR changes it (unlocked CLAUDE.md), so a test added to checks can prove the change ([#66](https://github.com/MajidBabaeifar/towercab/issues/66)) ([3f7198f](https://github.com/MajidBabaeifar/towercab/commit/3f7198f672c26bf60985e60ec44d1dd14378967b))
* **public:** issue and PR templates for the Towercab repo ([#108](https://github.com/MajidBabaeifar/towercab/issues/108)) ([b861b8d](https://github.com/MajidBabaeifar/towercab/commit/b861b8d491be38a26270a8be3b506e6e7ab8b0e6))
* **repo:** repo files, protected paths and towercab protect ([#28](https://github.com/MajidBabaeifar/towercab/issues/28)) ([556db25](https://github.com/MajidBabaeifar/towercab/commit/556db2554bc28318aa7bc0ef5eee9cf929f743a3))
* repos at runtime ([#113](https://github.com/MajidBabaeifar/towercab/issues/113)) ([68fb764](https://github.com/MajidBabaeifar/towercab/commit/68fb76474875bf763b97b3df23346863e10311fe))
* **ship:** deploy, e2e, rollback and fix forward after merge ([#103](https://github.com/MajidBabaeifar/towercab/issues/103)) ([872e181](https://github.com/MajidBabaeifar/towercab/commit/872e18108dce06e2ec61b674d86318c64b82fa9f))
* **ship:** done means works live ([#161](https://github.com/MajidBabaeifar/towercab/issues/161)) ([94363a5](https://github.com/MajidBabaeifar/towercab/commit/94363a54a8a9ef0b4d66b095ed5c6d354e49fd76))
* **skills:** /intent skill, linked by install.sh ([dfdf792](https://github.com/MajidBabaeifar/towercab/commit/dfdf7925c7050b48fc987ae6a9366ee5bc3cd051))
* Towercab v2 in TypeScript ([#58](https://github.com/MajidBabaeifar/towercab/issues/58)) ([5320f98](https://github.com/MajidBabaeifar/towercab/commit/5320f981dab254c43d147378ccd4584bc859fa20))
* **ui:** airspace shows a paused loop as a ground stop ([#120](https://github.com/MajidBabaeifar/towercab/issues/120)) ([0cbdc84](https://github.com/MajidBabaeifar/towercab/commit/0cbdc849a93c08f7b8ce80e3c2b8db015c31aec2))
* **ui:** airspace strip on the overview ([#79](https://github.com/MajidBabaeifar/towercab/issues/79)) ([53a5c9a](https://github.com/MajidBabaeifar/towercab/commit/53a5c9a100ecf7c313be344ae6a0bd52e0660178))
* **ui:** board tab and spend per repo ([#112](https://github.com/MajidBabaeifar/towercab/issues/112)) ([b551f77](https://github.com/MajidBabaeifar/towercab/commit/b551f77d973152db19676a05a7b65826c4e42a4f))
* **ui:** intents list and edits, intent pages, repos panel ([#39](https://github.com/MajidBabaeifar/towercab/issues/39)) ([3b613a6](https://github.com/MajidBabaeifar/towercab/commit/3b613a6268cfa4873773a3bed0e1f8512f138f1d))
* **ui:** keep showing "Merged by you" on the card after reload until the loop moves on ([#119](https://github.com/MajidBabaeifar/towercab/issues/119)) ([17f8282](https://github.com/MajidBabaeifar/towercab/commit/17f8282850d1c32a177bf64e1b1161a93c970d8b))
* **ui:** local web page with actions ([#35](https://github.com/MajidBabaeifar/towercab/issues/35)) ([fec0708](https://github.com/MajidBabaeifar/towercab/commit/fec070892ddd983a54f6fc4941db1a52092e976d))
* **ui:** recently finished on the overview ([#41](https://github.com/MajidBabaeifar/towercab/issues/41)) ([e0e6a00](https://github.com/MajidBabaeifar/towercab/commit/e0e6a005aebe24e5e621486ccf3899febcde17e1))
* **ui:** repos tab and feature lists ([#115](https://github.com/MajidBabaeifar/towercab/issues/115)) ([c464d96](https://github.com/MajidBabaeifar/towercab/commit/c464d96dd69fe058f783518c4926f14a340e029b))
* **ui:** ship stages and every code PR on the intent page ([#109](https://github.com/MajidBabaeifar/towercab/issues/109)) ([1d97389](https://github.com/MajidBabaeifar/towercab/commit/1d973893d772c3acc80b04488cd6329b9fdf2187))
* **ui:** ship stations stay; rollback and fix planes marked ([#110](https://github.com/MajidBabaeifar/towercab/issues/110)) ([b40e1fd](https://github.com/MajidBabaeifar/towercab/commit/b40e1fd4b9c2b4b3efaeec4422641cdc8f4a82af))
* **ui:** stage map with each stage's logs on the intent page ([#94](https://github.com/MajidBabaeifar/towercab/issues/94)) ([edd55e1](https://github.com/MajidBabaeifar/towercab/commit/edd55e1955376c348263054c9b04544fa94f5ff3))


### Bug Fixes

* **build:** a worker stopped by a compound-command refusal is resumed once ([#54](https://github.com/MajidBabaeifar/towercab/issues/54)) ([b98e7f1](https://github.com/MajidBabaeifar/towercab/commit/b98e7f19a0555f369066290d9730d41602545515))
* **commands:** my continue gives a red CI run one fresh rerun ([#50](https://github.com/MajidBabaeifar/towercab/issues/50)) ([6520895](https://github.com/MajidBabaeifar/towercab/commit/652089500250738c77346856392d12dd71639d3d))
* **events:** conflict merges the base first ([#116](https://github.com/MajidBabaeifar/towercab/issues/116)) ([3119ce3](https://github.com/MajidBabaeifar/towercab/commit/3119ce35fec2aecabe183e8fc247d95a883706a8))
* **github:** App git access to private repos ([#61](https://github.com/MajidBabaeifar/towercab/issues/61)) ([ecd9e85](https://github.com/MajidBabaeifar/towercab/commit/ecd9e85bb8b2b1b853ae7557272e0adce54ec28b))
* **intents:** broken Markdown in an intent is reported, not read as empty ([#76](https://github.com/MajidBabaeifar/towercab/issues/76)) ([04ce28e](https://github.com/MajidBabaeifar/towercab/commit/04ce28e5a3f954120baba212e61cb9dd0bcc4940))
* **intents:** every folder's ID is taken; suffixes resolve open first ([f3071ed](https://github.com/MajidBabaeifar/towercab/commit/f3071ed4b517c81f0228d5c76ae0109b76afd8b7))
* **intents:** git in its own env; clone --; never follow symlinks ([2c04bc1](https://github.com/MajidBabaeifar/towercab/commit/2c04bc13fb16245da1cb5389456c8b7eb1290d60))
* **intents:** issues become intent PRs the owner merges ([#143](https://github.com/MajidBabaeifar/towercab/issues/143)) ([3f9f1ff](https://github.com/MajidBabaeifar/towercab/commit/3f9f1ffa6df91a0283034f54cfa91cb8c496525e))
* **intents:** migrate drops nothing; note waits only for [!]/[~] ([26e725a](https://github.com/MajidBabaeifar/towercab/commit/26e725adc4ec9854cc28850ed7f91f3496030f3d))
* **intents:** one store op at a time; recover writes killed before push ([2ce65ed](https://github.com/MajidBabaeifar/towercab/commit/2ce65ed84a271db26c6561eebe675422b18cd8e9))
* **intents:** set/remove only Towercab fields; safe repo names, after ids ([64bb82b](https://github.com/MajidBabaeifar/towercab/commit/64bb82b9bc3d5acb11118daf281dabfa528c0730))
* **intents:** views put every value on one line ([e984c25](https://github.com/MajidBabaeifar/towercab/commit/e984c25633a8c35a1348a76f2351edf5c9060dfa))
* **loop:** a run that waits for a slot keeps its prompt ([#90](https://github.com/MajidBabaeifar/towercab/issues/90)) ([a8595df](https://github.com/MajidBabaeifar/towercab/commit/a8595dfa9d6e6578d9eea94846b953a440d67a59))
* **loop:** drain for self-update ([#170](https://github.com/MajidBabaeifar/towercab/issues/170)) ([39d04cf](https://github.com/MajidBabaeifar/towercab/commit/39d04cf0137a60fd932c51e8aeb59f388b02a8c8))
* **loop:** gh 2.46 calls only; one-line log lines ([#34](https://github.com/MajidBabaeifar/towercab/issues/34)) ([45b50b1](https://github.com/MajidBabaeifar/towercab/commit/45b50b1c22ee043ce386765145748eb84cd395f8))
* **loop:** my merge of the spec PR approves it; moves logged ([#40](https://github.com/MajidBabaeifar/towercab/issues/40)) ([9500196](https://github.com/MajidBabaeifar/towercab/commit/9500196d741a1adc59a6852b93977673f6c377cf))
* **loop:** restart on code change ([#160](https://github.com/MajidBabaeifar/towercab/issues/160)) ([e807405](https://github.com/MajidBabaeifar/towercab/commit/e807405f1a62454884a019ce9b47132dad9cbc9c))
* **pick:** parked intents wait for me ([#37](https://github.com/MajidBabaeifar/towercab/issues/37)) ([3f36177](https://github.com/MajidBabaeifar/towercab/commit/3f3617792b71d138a68abbee4efb2df2025eb741))
* **pipeline:** a repair round that changes nothing asks the owner ([#91](https://github.com/MajidBabaeifar/towercab/issues/91)) ([9180e5b](https://github.com/MajidBabaeifar/towercab/commit/9180e5b421eaa22a75b8bc221c0f5282cf77a500))
* **pipeline:** ask before checks write the build cache ([#107](https://github.com/MajidBabaeifar/towercab/issues/107)) ([f5f3b69](https://github.com/MajidBabaeifar/towercab/commit/f5f3b690499667f41610b817da7d845b15163acf))
* **pipeline:** build rounds start from a clean checkout; protect AGENTS.md ([#92](https://github.com/MajidBabaeifar/towercab/issues/92)) ([01662f1](https://github.com/MajidBabaeifar/towercab/commit/01662f1969916e9790d30fb8fd857e7feea84eea))
* **pipeline:** design keeps new spec rows out of the Live status line ([#65](https://github.com/MajidBabaeifar/towercab/issues/65)) ([b392bec](https://github.com/MajidBabaeifar/towercab/commit/b392beca36704fe1ec272fd74ac02cff13d54fee))
* **pipeline:** design writes nothing else on the Status line ([#70](https://github.com/MajidBabaeifar/towercab/issues/70)) ([a0f79ee](https://github.com/MajidBabaeifar/towercab/commit/a0f79eef1bb776df2af08323fb19268f8f2319a6))
* **pipeline:** owner steps don't block approval ([#152](https://github.com/MajidBabaeifar/towercab/issues/152)) ([f00ddde](https://github.com/MajidBabaeifar/towercab/commit/f00ddde0dbebb2b039926cd88d0d017460799abb))
* **pipeline:** proof repair says what runs on base ([#93](https://github.com/MajidBabaeifar/towercab/issues/93)) ([34d805a](https://github.com/MajidBabaeifar/towercab/commit/34d805a8a2aa0eb468b133f75a6abd1cf7bc54f7))
* **pipeline:** publish past leftover branches, and delete the branches of closed PRs ([#87](https://github.com/MajidBabaeifar/towercab/issues/87)) ([61d1bce](https://github.com/MajidBabaeifar/towercab/commit/61d1bcef53e9d8cd97d8c919dcabde0fb17550c9))
* **pipeline:** read conditional yes as allow ([#162](https://github.com/MajidBabaeifar/towercab/issues/162)) ([40ca94e](https://github.com/MajidBabaeifar/towercab/commit/40ca94e222321b2779863d8c2f1d15c57e28c2b3))
* **proof:** setup runs on the bare base, then the tests are laid ([#55](https://github.com/MajidBabaeifar/towercab/issues/55)) ([62c689e](https://github.com/MajidBabaeifar/towercab/commit/62c689eb9f699743f6a40d1ceee9c75a112cbdd2))
* **publish:** an unchanged head after red CI gets an empty commit, so CI runs afresh ([#52](https://github.com/MajidBabaeifar/towercab/issues/52)) ([6a220e4](https://github.com/MajidBabaeifar/towercab/commit/6a220e4a9135fe0f5d2023f40a1d8c26255796c6))
* **publish:** base merges may change pushed tests ([#118](https://github.com/MajidBabaeifar/towercab/issues/118)) ([e8f5362](https://github.com/MajidBabaeifar/towercab/commit/e8f53622fbfd222e9eaab7f673e97fd3e994d3b9))
* **repo:** install the Playwright browser in Towercab missions so screenshots run ([#78](https://github.com/MajidBabaeifar/towercab/issues/78)) ([c12ee82](https://github.com/MajidBabaeifar/towercab/commit/c12ee82b76ea9cee04180be373137b30c239a4f9))
* **ship:** fetch base before reading the live block ([#104](https://github.com/MajidBabaeifar/towercab/issues/104)) ([52d18a6](https://github.com/MajidBabaeifar/towercab/commit/52d18a62e768a2d1e880c6632d8137d1fd7bcd7a))
* **skills:** /intent commits the title through a quoted heredoc ([#26](https://github.com/MajidBabaeifar/towercab/issues/26)) ([95d8d49](https://github.com/MajidBabaeifar/towercab/commit/95d8d491346c7510cf71b53cad341c6b238933bc))
* Towercab resolves every wait itself; one intent per repo ([#49](https://github.com/MajidBabaeifar/towercab/issues/49)) ([3c4ea37](https://github.com/MajidBabaeifar/towercab/commit/3c4ea378fa69cf7ef630463f1739be336b5c8114))
* **ui:** the loop retries a held UI port; a standalone ui yields to the loop ([#53](https://github.com/MajidBabaeifar/towercab/issues/53)) ([ec6175d](https://github.com/MajidBabaeifar/towercab/commit/ec6175d848aa46001614af396409f6863f2b79d2))
* v2's first run on v1 leftovers ([#60](https://github.com/MajidBabaeifar/towercab/issues/60)) ([7595e21](https://github.com/MajidBabaeifar/towercab/commit/7595e21d0e2a24213cfec31a9980f3f258aad575))
* workers get a writable cache; a check timeout waits on me ([#51](https://github.com/MajidBabaeifar/towercab/issues/51)) ([cc07499](https://github.com/MajidBabaeifar/towercab/commit/cc074991c402cb83c06df9dd736abf022b5a49c0))


### Documentation

* **specs:** Towercab v2 ([#57](https://github.com/MajidBabaeifar/towercab/issues/57)) ([c8b2326](https://github.com/MajidBabaeifar/towercab/commit/c8b2326e8c5d34e2aa27614d334f6619aae353cc))
