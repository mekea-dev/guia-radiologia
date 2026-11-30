# Painel de Estudos · Odontologia (UFPR)

Painel de guias de estudo de Odontologia, publicado como site estático pelo GitHub Pages. O primeiro guia é **Radiologia Odontológica**, com fichas por lesão, tabelas comparativas e quadros de radiografias.

## Acesso por perfil

As páginas deste repositório ficam **cifradas**: o navegador só as abre com usuário e senha, e cada usuário tem um perfil.

| Perfil | O que faz |
| --- | --- |
| `admin` | Adiciona e remove radiografias e usa o menu de sincronização (nuvem, no topo). |
| `estudo` | Somente leitura: vê as fichas e as radiografias, sem nenhum controle de edição. |

- Para **escrever** no site (enviar ou remover imagens) é preciso um token do GitHub. Há duas formas:
  1. **Token embutido no login da admin (recomendado).** Qualquer aparelho que entrar como admin já envia e remove imagens, sem colar nada. Veja a seção abaixo.
  2. Sem token embutido, a admin cola o token uma vez em cada aparelho (menu de sincronização). Ele fica só naquele navegador.
- Sem token ninguém consegue alterar nada, nem com a senha: o perfil `estudo` nunca recebe nem usa token.
- Usuários, senhas e token ficam em `senhas.json`, **fora do Git**.
- Tema claro e escuro (botão no topo), lembrado por aparelho; na primeira visita segue o sistema.

### Token embutido no login da admin

No `senhas.json`, acrescente o campo `token` ao usuário `admin`:

```json
{
  "gabi": { "senha": "uma frase longa so da gabi", "papel": "admin", "token": "github_pat_..." },
  "estudo": { "senha": "...", "papel": "estudo" }
}
```

Depois rode o build e publique. O token vai **dentro do envelope cifrado do admin** (nunca no texto claro e nunca no envelope do aluno) e só existe na memória da página: não é gravado no navegador.

Como o site é público, esse token fica protegido **somente pela senha do admin**. Por isso:

- O build **recusa** token com senha de menos de 14 caracteres. Use uma frase de 4 ou 5 palavras.
- Crie um token *fine-grained* só para este repositório, com **Contents: Read and write** e validade de até 1 ano. Quando vencer, a tela mostra um aviso (as fotos continuam aparecendo): gere outro, troque no `senhas.json`, rode o build e publique.
- Se a senha do admin vazar, apague o token em GitHub → Settings → Developer settings → Fine-grained tokens.
- Mais seguro ainda: guardar as imagens em um repositório separado só para elas e dar ao token acesso apenas a esse repositório, assim um token vazado não consegue alterar o site.

## Trabalhando localmente

Precisa só do Node 18 ou mais novo. Os arquivos em texto claro ficam em `src/` (**fora do Git**, porque este repositório é público):

```
src/
  index.html           página inicial do painel
  radiologia/          um guia = uma pasta com index.html (+ guia.js)
  _tema.css  _guia.css  _topo.html  _app.js  _marca.svg  _boot.js   peças compartilhadas (começam com "_")
senhas.json            { "gabi": { "senha": "...", "papel": "admin" }, "estudo": { "senha": "...", "papel": "estudo" } }
```

```
node ferramentas/build.mjs            gera index.html e radiologia/index.html (cifrados)
node ferramentas/build.mjs --servir   gera e abre em http://localhost:8080, refazendo ao salvar em src/
node ferramentas/build.mjs --extrair  recupera as fontes (para src-recuperado/) a partir das páginas publicadas
```

Para publicar: rode o build, faça o commit e dê push em `main` e em `gh-pages`.

Para mudar uma senha, edite `senhas.json` e rode o build; quem já estava logado precisa entrar de novo.

`--extrair` usa a senha do admin do `senhas.json`; se o arquivo se perdeu junto com `src/`, informe por variável de ambiente (`PAINEL_USUARIO` e `PAINEL_SENHA`).

### Adicionar um guia novo

1. Crie `src/<guia>/index.html` (use `src/radiologia/index.html` como modelo: `<!--include:_tema.css-->`, `_guia.css`, `_topo.html` e `_app.js`).
2. Acrescente o guia na lista de `src/index.html`.
3. Rode o build.

## Branches

- `main` e `gh-pages`: o site. O GitHub Pages publica a `gh-pages`.
- `dados`: só as imagens (`fotos/<id-do-quadro>/…`), gravadas pelo próprio site.

## Cuidados

- O nome do repositório (`guia-radiologia`) está fixo em `src/radiologia/guia.js` (`OWNER`/`REPO`). Se renomear o repositório, atualize lá, ou as imagens deixam de aparecer.
- Nunca mude os `data-key` dos quadros de radiografia: eles são o nome das pastas em `dados/fotos/`.
- **Repositório privado:** o site lê as imagens da branch `dados` sem login, então um repositório privado faria as imagens sumirem para os alunos; e o GitHub Pages com repositório privado exige plano pago (Pro ou Team). Enquanto o repositório for público, mantenha nele só os arquivos cifrados: as fontes em texto claro ficam em `src/`, fora do Git.
- Como o site é público, a senha é só uma barreira: senhas curtas podem ser adivinhadas por quem baixar as páginas cifradas e testar offline. Prefira senhas mais longas.
