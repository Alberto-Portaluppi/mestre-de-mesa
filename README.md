# Mestre de Mesa

Painel do mestre para RPG de mesa, em português, **compatível com a quinta edição (5E compatible)**.

**Abrir o site: https://alberto-portaluppi.github.io/mestre-de-mesa/**

**Fichas dos jogadores: [Ficha 5.5](https://zaitbr-bit.github.io/D-D_2024/site/)**, site parceiro feito por [zaitbr-bit](https://github.com/zaitbr-bit). A aba Players importa o `.json` exportado de lá.

É HTML, CSS e JavaScript puros: não instala nada e não precisa de servidor.

## Como usar

Abra o link acima, ou baixe a pasta e abra `index.html` no navegador.

Tudo fica salvo no navegador que você usa (`localStorage`). Limpar os dados do navegador apaga as sessões.

## O que tem

- **Sessões**: campanhas, roteiro em Markdown, imagens e combates de cada sessão, em cards que se arrastam.
- **Iniciativa**: ordem de turnos, rodadas, PV, CA, condições, magias com duração e concentração, desfazer e cálculo de multidão.
- **Players**: importa a ficha em `.json` exportada do [Ficha 5.5](https://zaitbr-bit.github.io/D-D_2024/site/) e mostra o que ele pode fazer no turno. O formato aceito está no exemplo de `tools/test_ficha.js`.
- **Bestiário**: 342 criaturas do SRD 5.2.1, em português (tradução própria), com o tema de tesouro sugerido para cada uma. A busca também aceita o nome em inglês. Dá para editar e criar criaturas.
- **Montar combate**: dificuldade pelo orçamento de XP do SRD.
- **Recompensas**: sorteio de moedas e de itens mágicos do SRD. As fórmulas são deste projeto, não de um livro.
- **Colinha**: ações, condições, regras rápidas e 339 magias resumidas em português.

## Páginas para consulta

- [Bestiário 5E em português](https://alberto-portaluppi.github.io/mestre-de-mesa/bestiario-5e.html), com uma página para cada criatura
- [Magias 5E em português](https://alberto-portaluppi.github.io/mestre-de-mesa/magias-5e.html)
- [Rastreador de iniciativa 5E](https://alberto-portaluppi.github.io/mestre-de-mesa/rastreador-de-iniciativa.html)
- [Calculadora de encontros 5E](https://alberto-portaluppi.github.io/mestre-de-mesa/calculadora-de-encontros.html)

O conteúdo é só o do SRD. O que existe apenas nos livros não está aqui, mas você pode cadastrar as suas criaturas no Bestiário para uso próprio.

## Contato

Achou um erro ou tem uma sugestão? Abra uma [issue](https://github.com/Alberto-Portaluppi/mestre-de-mesa/issues). É um projeto pessoal, feito no tempo livre, então a resposta pode demorar.

## Testes

```
node tools/test_sync.js
node tools/test_ficha.js
```

## Licenças

O código é livre, sob a [licença MIT](LICENSE). O conteúdo de jogo (pasta `data/`) vem do SRD 5.2.1 e segue a CC-BY-4.0. Detalhes em [LICENCAS.md](LICENCAS.md).

Projeto independente e não oficial.

This work includes material from the System Reference Document 5.2.1 (“SRD 5.2.1”) by Wizards of the Coast LLC, available at https://www.dndbeyond.com/srd. The SRD 5.2.1 is licensed under the Creative Commons Attribution 4.0 International License, available at https://creativecommons.org/licenses/by/4.0/legalcode.
